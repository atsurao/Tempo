import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { ManagerError } from "../../Tempo/src/lib/manager/errors";
import type { AgentConfig } from "./config";
import type { Mailbox, MailboxFolder, MailMessage } from "./email";

/**
 * The only place that touches a mailbox. Gmail exposes labels as folders, so
 * "label" means copy into the label's folder, and archive means move to All
 * Mail. Only the folders the caller names are ever opened.
 */

const ALL_MAIL = "[Gmail]/All Mail";
const INBOX = "INBOX";
const SNIPPET_BYTES = 8192;

function address(envelope: unknown): string {
  const from = (envelope as { from?: Array<{ name?: string; address?: string }> } | undefined)?.from;
  const first = from?.[0];
  if (!first) return "";
  return first.name ? `${first.name} <${first.address ?? ""}>` : first.address ?? "";
}

export class ImapMailbox implements Mailbox {
  private constructor(private readonly client: ImapFlow) {}

  static async connect(config: AgentConfig): Promise<ImapMailbox> {
    if (!config.imap.user || !config.imap.password) {
      throw new ManagerError(
        "Email is on, but there is no app password. Put TEMPO_IMAP_USER and TEMPO_IMAP_PASSWORD in agent.env (or the Keychain).",
      );
    }
    const client = new ImapFlow({
      host: config.imap.host,
      port: config.imap.port,
      secure: true,
      auth: { user: config.imap.user, pass: config.imap.password },
      logger: false,
      clientInfo: { name: "Tempo", version: "0.5.0" },
    });
    await client.connect();
    return new ImapMailbox(client);
  }

  async folders(): Promise<string[]> {
    const list = await this.client.list();
    return list.map((entry) => entry.path);
  }

  async examine(folder: string): Promise<MailboxFolder> {
    const lock = await this.client.getMailboxLock(folder);
    try {
      const box = this.client.mailbox;
      if (!box) throw new ManagerError(`Could not open ${folder}.`);
      const uids = (await this.client.search({ all: true }, { uid: true })) ?? [];
      return {
        uidValidity: Number(box.uidValidity),
        uids: Array.isArray(uids) ? uids : [],
      };
    } finally {
      lock.release();
    }
  }

  async fetch(folder: string, uids: number[]): Promise<MailMessage[]> {
    const lock = await this.client.getMailboxLock(folder);
    try {
      const messages: MailMessage[] = [];
      for (const uid of uids) {
        const fetched = await this.client.fetchOne(
          uid,
          {
            uid: true,
            envelope: true,
            source: { start: 0, maxLength: SNIPPET_BYTES },
          },
          { uid: true },
        );
        if (!fetched) continue;
        let snippet = "";
        if (fetched.source) {
          try {
            const parsed = await simpleParser(fetched.source);
            snippet = (parsed.text ?? "").replace(/\s+/g, " ").trim().slice(0, 2000);
          } catch {
            // A partial MIME body is allowed to fail parsing; the envelope is still useful.
          }
        }
        messages.push({
          folder,
          uid,
          messageId: fetched.envelope?.messageId ?? `${folder}:${uid}`,
          from: address(fetched.envelope),
          subject: fetched.envelope?.subject ?? "",
          date: fetched.envelope?.date ? new Date(fetched.envelope.date).getTime() : Date.now(),
          snippet,
        });
      }
      return messages;
    } finally {
      lock.release();
    }
  }

  async addLabel(folder: string, uid: number, labelFolder: string): Promise<void> {
    const lock = await this.client.getMailboxLock(folder);
    try {
      await this.client.messageCopy(uid, labelFolder, { uid: true });
    } finally {
      lock.release();
    }
  }

  async removeLabel(labelFolder: string, messageId: string): Promise<void> {
    const lock = await this.client.getMailboxLock(labelFolder);
    try {
      // The folder holds the label; moving its copy back to the inbox removes
      // the label. The original mail is not deleted at any point.
      const found = await this.client.search(
        { header: { "message-id": messageId } },
        { uid: true },
      );
      const uid = Array.isArray(found) ? found[0] : undefined;
      if (uid != null) await this.client.messageMove(uid, INBOX, { uid: true });
    } catch {
      // If it already moved, the mailbox is in the state we wanted.
    } finally {
      lock.release();
    }
  }

  async archive(folder: string, uid: number): Promise<void> {
    const lock = await this.client.getMailboxLock(folder);
    try {
      await this.client.messageMove(uid, ALL_MAIL, { uid: true });
    } finally {
      lock.release();
    }
  }

  async unarchive(messageId: string): Promise<void> {
    const lock = await this.client.getMailboxLock(ALL_MAIL);
    try {
      const found = await this.client.search(
        { header: { "message-id": messageId } },
        { uid: true },
      );
      const uid = Array.isArray(found) ? found[0] : undefined;
      if (uid != null) await this.client.messageMove(uid, INBOX, { uid: true });
    } finally {
      lock.release();
    }
  }

  async close(): Promise<void> {
    try {
      await this.client.logout();
    } catch {
      // A dropped connection is already closed.
    }
  }
}

export async function openImapMailbox(config: AgentConfig): Promise<Mailbox> {
  return ImapMailbox.connect(config);
}
