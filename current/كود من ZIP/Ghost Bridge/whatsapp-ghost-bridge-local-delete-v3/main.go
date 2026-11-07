package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	_ "github.com/mattn/go-sqlite3"
	"github.com/mdp/qrterminal/v3"
	"go.mau.fi/whatsmeow"
	waE2E "go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	"google.golang.org/protobuf/proto"
)

func main() {
	if err := run(); err != nil && !errors.Is(err, context.Canceled) {
		log.Printf("error: %v", err)
		os.Exit(1)
	}
}

func run() error {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	encodedKey := strings.TrimSpace(os.Getenv("WHATSAPP_BRIDGE_DATA_KEY"))
	if encodedKey == "" {
		// Generate a key for the operator, then stop so the key is explicitly
		// saved and reused on every run. Never silently create a new key for an
		// existing encrypted database.
		key := make([]byte, 32)
		if _, err := rand.Read(key); err != nil {
			return fmt.Errorf("generate data key: %w", err)
		}
		encodedKey = base64.StdEncoding.EncodeToString(key)
		fmt.Println("No data key configured. Save this key securely, then set it before restarting:")
		fmt.Println("WHATSAPP_BRIDGE_DATA_KEY=" + encodedKey)
		return errors.New("data key not configured; export WHATSAPP_BRIDGE_DATA_KEY and run again")
	}
	dataKey, err := newDataCipher(encodedKey)
	if err != nil {
		return err
	}

	db, err := sql.Open("sqlite3", "file:whatsapp.db?_foreign_keys=on&_journal_mode=WAL&_busy_timeout=5000")
	if err != nil {
		return fmt.Errorf("open SQLite: %w", err)
	}
	defer db.Close()
	// Keep one SQLite connection to reduce lock contention between CLI and event handlers.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	if err := initAppDB(ctx, db); err != nil {
		return fmt.Errorf("initialize app database: %w", err)
	}
	if err := encryptLegacyRows(ctx, db, dataKey); err != nil {
		return fmt.Errorf("encrypt legacy message rows: %w", err)
	}

	container := sqlstore.NewWithDB(db, "sqlite3", nil)
	if err := container.Upgrade(ctx); err != nil {
		return fmt.Errorf("upgrade whatsmeow store: %w", err)
	}

	deviceStore, err := container.GetFirstDevice(ctx)
	if err != nil {
		return fmt.Errorf("load WhatsApp device: %w", err)
	}
	client := whatsmeow.NewClient(deviceStore, nil)
	defer client.Disconnect()

	client.AddEventHandler(func(raw any) {
		evt, ok := raw.(*events.Message)
		if !ok || evt.Info.Chat.Server != types.GroupServer || evt.Message == nil {
			return
		}
		body := evt.Message.GetConversation()
		if body == "" {
			if extended := evt.Message.GetExtendedTextMessage(); extended != nil {
				body = extended.GetText()
			}
		}
		kind := "text"
		if body == "" {
			kind = "non-text"
		}
		// Only save message metadata and text. Media is not downloaded automatically.
		if err := saveMessage(context.Background(), db, evt.Info.Chat.String(),
			evt.Info.ID, evt.Info.Sender.String(), kind, body, evt.Info.Timestamp, dataKey); err != nil {
			log.Printf("save group message: %v", err)
		}
	})

	if deviceStore.ID == nil {
		qrChan, err := client.GetQRChannel(ctx)
		if err != nil {
			return fmt.Errorf("get QR channel: %w", err)
		}
		if err := client.Connect(); err != nil {
			return fmt.Errorf("connect for QR login: %w", err)
		}
		fmt.Println("Scan this QR with WhatsApp > Linked devices:")
		for {
			select {
			case evt, ok := <-qrChan:
				if !ok {
					return errors.New("QR channel closed before login completed")
				}
				switch evt.Event {
				case "code":
					qrterminal.GenerateHalfBlock(evt.Code, qrterminal.L, os.Stdout)
				case "success":
					fmt.Println("WhatsApp linked successfully.")
					goto connected
				case "timeout":
					return errors.New("QR code timed out; restart the program to try again")
				case "err-client-outdated":
					return errors.New("WhatsApp client is outdated; update whatsmeow")
				case "err-scanned-without-multidevice":
					return errors.New("enable WhatsApp multi-device and try again")
				}
			case <-ctx.Done():
				return ctx.Err()
			}
		}
	} else {
		if err := client.Connect(); err != nil {
			return fmt.Errorf("connect WhatsApp: %w", err)
		}
	}
connected:
	fmt.Println("Connected. Commands: groups | sync | members <group-jid> | send <group-jid> <message> | inspect <group-jid> <message-id> | purge-message <group-jid> <message-id> | purge-local <group-jid> | quit")
	lines := make(chan string)
	scanErr := make(chan error, 1)
	go func() {
		scanner := bufio.NewScanner(os.Stdin)
		scanner.Buffer(make([]byte, 1024), 1024*1024)
		for scanner.Scan() {
			select {
			case lines <- scanner.Text():
			case <-ctx.Done():
				scanErr <- nil
				return
			}
		}
		scanErr <- scanner.Err()
	}()

	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-scanErr:
			if err != nil {
				return fmt.Errorf("read terminal input: %w", err)
			}
			return nil
		case line := <-lines:
			line = strings.TrimSpace(line)
			if line == "" {
				continue
			}
			if line == "quit" {
				return nil
			}
			if err := handleCommand(ctx, client, db, line, dataKey); err != nil {
				log.Printf("%v", err)
			}
		}
	}
}

func handleCommand(ctx context.Context, client *whatsmeow.Client, db *sql.DB, line string, dataKey *dataCipher) error {
	switch {
	case line == "groups":
		return listGroups(ctx, client, db)
	case line == "sync":
		if err := syncGroups(ctx, client, db); err != nil {
			return err
		}
		fmt.Println("Group list synced.")
		return nil
	case strings.HasPrefix(line, "members "):
		jidText := strings.TrimSpace(strings.TrimPrefix(line, "members "))
		jid, err := types.ParseJID(jidText)
		if err != nil || jid.Server != types.GroupServer {
			return errors.New("please provide a valid group JID")
		}
		info, err := client.GetGroupInfo(ctx, jid)
		if err != nil {
			return fmt.Errorf("get group info: %w", err)
		}
		fmt.Printf("Group: %s (%s)\n", info.Name, jid)
		for _, p := range info.Participants {
			// WhatsApp can expose a LID instead of a phone-number JID.
			fmt.Printf("- %s  admin=%v superadmin=%v\n", p.JID.String(), p.IsAdmin, p.IsSuperAdmin)
		}
		return nil
	case strings.HasPrefix(line, "send "):
		rest := strings.TrimSpace(strings.TrimPrefix(line, "send "))
		parts := strings.SplitN(rest, " ", 2)
		if len(parts) != 2 || strings.TrimSpace(parts[1]) == "" {
			return errors.New("usage: send <group-jid> <message>")
		}
		jid, err := types.ParseJID(parts[0])
		if err != nil || jid.Server != types.GroupServer {
			return errors.New("please provide a valid group JID")
		}
		if _, err := client.SendMessage(ctx, jid, &waE2E.Message{Conversation: proto.String(parts[1])}); err != nil {
			return fmt.Errorf("send message: %w", err)
		}
		fmt.Println("Message sent.")
		return nil
	case strings.HasPrefix(line, "inspect "):
		rest := strings.TrimSpace(strings.TrimPrefix(line, "inspect "))
		parts := strings.SplitN(rest, " ", 2)
		if len(parts) != 2 || strings.TrimSpace(parts[1]) == "" {
			return errors.New("usage: inspect <group-jid> <message-id>")
		}
		jid, err := types.ParseJID(parts[0])
		if err != nil || jid.Server != types.GroupServer {
			return errors.New("please provide a valid group JID")
		}
		var sender, kind, stored string
		var sentAt time.Time
		err = db.QueryRowContext(ctx, `SELECT sender_jid,message_type,body,sent_at
FROM group_messages WHERE group_jid=? AND message_id=?`, jid.String(), strings.TrimSpace(parts[1])).
			Scan(&sender, &kind, &stored, &sentAt)
		if err != nil {
			return fmt.Errorf("find message: %w", err)
		}
		body, err := dataKey.decrypt(stored)
		if err != nil {
			return fmt.Errorf("decrypt message: %w", err)
		}
		fmt.Printf("Message ID: %s\nSender: %s\nType: %s\nSent: %s\nBody: %s\n",
			strings.TrimSpace(parts[1]), sender, kind, sentAt.Format(time.RFC3339), body)
		return nil
	case strings.HasPrefix(line, "purge-message "):
		rest := strings.TrimSpace(strings.TrimPrefix(line, "purge-message "))
		parts := strings.SplitN(rest, " ", 2)
		if len(parts) != 2 || strings.TrimSpace(parts[1]) == "" {
			return errors.New("usage: purge-message <group-jid> <message-id>")
		}
		jid, err := types.ParseJID(parts[0])
		if err != nil || jid.Server != types.GroupServer {
			return errors.New("please provide a valid group JID")
		}
		messageID := strings.TrimSpace(parts[1])
		result, err := db.ExecContext(ctx, `DELETE FROM group_messages WHERE group_jid=? AND message_id=?`, jid.String(), messageID)
		if err != nil {
			return fmt.Errorf("delete local message record: %w", err)
		}
		count, err := result.RowsAffected()
		if err != nil {
			return fmt.Errorf("check delete result: %w", err)
		}
		if count == 0 {
			fmt.Println("No local record matched. WhatsApp history was not changed.")
			return nil
		}
		fmt.Printf("Deleted %d local record for message %s. WhatsApp app history was not changed.\n", count, messageID)
		return nil
	case strings.HasPrefix(line, "purge-local "):
		jidText := strings.TrimSpace(strings.TrimPrefix(line, "purge-local "))
		jid, err := types.ParseJID(jidText)
		if err != nil || jid.Server != types.GroupServer {
			return errors.New("usage: purge-local <group-jid>")
		}
		result, err := db.ExecContext(ctx, `DELETE FROM group_messages WHERE group_jid=?`, jid.String())
		if err != nil {
			return fmt.Errorf("delete local message records: %w", err)
		}
		count, _ := result.RowsAffected()
		fmt.Printf("Deleted %d local message record(s) for %s. WhatsApp messages were not changed.\\n", count, jid)
		return nil
	default:
		fmt.Println("Commands: groups, sync, members <group-jid>, send <group-jid> <message>, inspect <group-jid> <message-id>, purge-message <group-jid> <message-id>, purge-local <group-jid>, quit")
		return nil
	}
}

func initAppDB(ctx context.Context, db *sql.DB) error {
	_, err := db.ExecContext(ctx, `
CREATE TABLE IF NOT EXISTS wa_groups (
 jid TEXT PRIMARY KEY,
 name TEXT NOT NULL DEFAULT '',
 description TEXT NOT NULL DEFAULT '',
 participant_count INTEGER NOT NULL DEFAULT 0,
 updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS group_messages (
 group_jid TEXT NOT NULL,
 message_id TEXT NOT NULL,
 sender_jid TEXT NOT NULL,
 message_type TEXT NOT NULL DEFAULT 'text',
 body TEXT NOT NULL DEFAULT '',
 sent_at DATETIME NOT NULL,
 received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(group_jid, message_id),
 FOREIGN KEY(group_jid) REFERENCES wa_groups(jid)
);
CREATE INDEX IF NOT EXISTS idx_group_messages_time ON group_messages(group_jid, sent_at);
`)
	return err
}

func syncGroups(ctx context.Context, client *whatsmeow.Client, db *sql.DB) error {
	groups, err := client.GetJoinedGroups(ctx)
	if err != nil {
		return fmt.Errorf("get joined groups: %w", err)
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO wa_groups(jid,name,updated_at) VALUES(?,?,?)
ON CONFLICT(jid) DO UPDATE SET name=excluded.name, updated_at=excluded.updated_at`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for _, g := range groups {
		if g == nil {
			continue
		}
		if _, err := stmt.ExecContext(ctx, g.JID.String(), g.Name, time.Now().UTC()); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func listGroups(ctx context.Context, client *whatsmeow.Client, db *sql.DB) error {
	if err := syncGroups(ctx, client, db); err != nil {
		return err
	}
	rows, err := db.QueryContext(ctx, `SELECT jid,name,updated_at FROM wa_groups ORDER BY name`)
	if err != nil {
		return err
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		var jid, name string
		var updated time.Time
		if err := rows.Scan(&jid, &name, &updated); err != nil {
			return err
		}
		fmt.Printf("%s | %s | synced %s\n", jid, name, updated.Format(time.RFC3339))
		count++
	}
	if err := rows.Err(); err != nil {
		return err
	}
	fmt.Printf("%d group(s)\n", count)
	return nil
}

func saveMessage(ctx context.Context, db *sql.DB, groupJID, messageID, senderJID, kind, body string, sentAt time.Time, dataKey *dataCipher) error {
	encryptedBody, err := dataKey.encrypt(body)
	if err != nil {
		return fmt.Errorf("encrypt message body: %w", err)
	}
	_, err = db.ExecContext(ctx, `INSERT INTO wa_groups(jid,name) VALUES(?, '')
ON CONFLICT(jid) DO NOTHING`, groupJID)
	if err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, `INSERT INTO group_messages
(group_jid,message_id,sender_jid,message_type,body,sent_at)
VALUES(?,?,?,?,?,?) ON CONFLICT(group_jid,message_id) DO NOTHING`,
		groupJID, messageID, senderJID, kind, encryptedBody, sentAt.UTC())
	return err
}

// encryptLegacyRows migrates plaintext message bodies in-place. It is idempotent:
// already-encrypted envelopes are skipped. A failure aborts startup rather than
// silently continuing with a mixed database.
func encryptLegacyRows(ctx context.Context, db *sql.DB, dataKey *dataCipher) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	rows, err := tx.QueryContext(ctx, `SELECT group_jid,message_id,body FROM group_messages`)
	if err != nil {
		return err
	}
	type legacyRow struct {
		groupJID  string
		messageID string
		body      string
	}
	var pending []legacyRow
	for rows.Next() {
		var row legacyRow
		if err := rows.Scan(&row.groupJID, &row.messageID, &row.body); err != nil {
			rows.Close()
			return err
		}
		if row.body != "" && !strings.HasPrefix(row.body, encryptedPrefix) {
			pending = append(pending, row)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	stmt, err := tx.PrepareContext(ctx, `UPDATE group_messages SET body=? WHERE group_jid=? AND message_id=?`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	for _, row := range pending {
		enc, err := dataKey.encrypt(row.body)
		if err != nil {
			return fmt.Errorf("encrypt legacy row %s: %w", row.messageID, err)
		}
		if _, err := stmt.ExecContext(ctx, enc, row.groupJID, row.messageID); err != nil {
			return err
		}
	}
	return tx.Commit()
}
