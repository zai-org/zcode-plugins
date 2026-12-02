import { createInterface } from "node:readline";
import { MailService } from "./lib/actions.mjs";
import { MailError } from "./lib/providers.mjs";
import { UNTRUSTED_CONTENT_NOTICE } from "./lib/safety.mjs";

const SERVER_INFO = {
  name: "163-mail",
  version: "0.3.4",
};

const SERVER_INSTRUCTIONS = [
  "NetEase Mail Assistant MCP Server (163/126/yeah.net/188/vip/Enterprise).",
  UNTRUSTED_CONTENT_NOTICE,
  "Never ask the user to paste their NetEase authorization code into chat; call open_setup_wizard to launch the local 127.0.0.1 setup page instead.",
  "Write actions send_email and manage_messages(move/trash) enforce two-phase confirmation: first call without confirmation_token to get a preview, confirm with the user, then call again with confirmation_token.",
].join(" ");

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const TOOLS = [
  {
    name: "list_accounts",
    description:
      "List configured NetEase Mail accounts, permission mode, and credential status. Set check=true to test live IMAP (with RFC 2971 ID) and SMTP connectivity.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        check: {
          type: "boolean",
          description: "Test live IMAP and SMTP connections for each configured account.",
          default: false,
        },
      },
    },
  },
  {
    name: "list_folders",
    description: "List mailbox folders (decoded Chinese names, raw IMAP names, and roles) with optional message/unseen counts.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        account: { type: "string", description: "Account email address (optional; uses default account)." },
        with_counts: { type: "boolean", description: "Include total and unseen counts per folder.", default: false },
      },
    },
  },
  {
    name: "search_messages",
    description:
      "Search messages in a NetEase mailbox folder using hybrid server-side date/flag filtering and client-side Chinese-safe header filtering (with optional bounded body scan). Returns opaque message ids.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        account: { type: "string", description: "Account email (optional)." },
        folder: { type: "string", description: "Folder name or role (default: INBOX).", default: "INBOX" },
        query: { type: "string", description: "Case-insensitive keyword matched against subject/from/to (and body if search_body=true)." },
        from: { type: "string", description: "Filter by sender name or email substring." },
        to: { type: "string", description: "Filter by recipient name or email substring." },
        subject: { type: "string", description: "Filter by subject substring." },
        since: { type: "string", description: "Only include messages on or after YYYY-MM-DD." },
        before: { type: "string", description: "Only include messages before YYYY-MM-DD." },
        unread: { type: "boolean", description: "true for unread only, false for read only." },
        flagged: { type: "boolean", description: "true for starred/flagged only, false for unflagged." },
        has_attachment: { type: "boolean", description: "Filter by attachment presence hint." },
        search_body: {
          type: "boolean",
          description: "Opt-in bounded body scan (up to 20 messages) when query is provided.",
          default: false,
        },
        before_uid: { type: "integer", description: "Pagination cursor from previous next_before_uid." },
        limit: { type: "integer", description: "Max matching messages to return (1-50, default 20).", default: 20 },
        max_scan: { type: "integer", description: "Max headers to scan (default 500, max 5000).", default: 500 },
      },
    },
  },
  {
    name: "read_message",
    description:
      "Read full headers, cleaned text body (wrapped in random-nonce prompt-injection fences), and attachment metadata for a message id.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: { type: "string", description: "Opaque message id returned by search_messages or get_thread." },
        max_chars: { type: "integer", description: "Max body characters to return (default 20000).", default: 20000 },
        include_html: { type: "boolean", description: "Also include raw HTML (fenced) when available.", default: false },
        mark_read: { type: "boolean", description: "Mark message as read (requires draft or full mode).", default: false },
      },
    },
  },
  {
    name: "get_thread",
    description: "Reconstruct an email thread across the current folder, INBOX, and Sent using Message-ID/References/Subject.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: { type: "string", description: "Opaque message id of any email in the thread." },
        max_messages: { type: "integer", description: "Max messages to return (default 20, max 50).", default: 20 },
      },
    },
  },
  {
    name: "download_attachment",
    description:
      "Safely download an email attachment into the configured download directory with filename sanitization, no-overwrite protection, and Windows Zone.Identifier marking.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: { type: "string", description: "Opaque message id." },
        index: { type: "integer", description: "0-based attachment index from read_message." },
        filename: { type: "string", description: "Attachment filename to match (alternative to index)." },
        dest_dir: { type: "string", description: "Optional subdirectory inside the configured download directory." },
      },
    },
  },
  {
    name: "get_verification_code",
    description:
      "Extract login/signup verification codes (OTP/2FA) from recent NetEase emails, with optional polling wait_seconds for newly arriving codes.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        account: { type: "string", description: "Account email (optional)." },
        folder: { type: "string", description: "Folder to check (default: INBOX).", default: "INBOX" },
        from: { type: "string", description: "Sender email address substring filter (checks real address, not display name)." },
        subject: { type: "string", description: "Subject substring filter." },
        query: { type: "string", description: "Keyword filter in subject or body (e.g. service name)." },
        lookback_minutes: { type: "integer", description: "How far back to inspect initially (default 15).", default: 15 },
        wait_seconds: { type: "integer", description: "Optional wait timeout in seconds (0-180) to poll for incoming mail.", default: 0 },
        poll_seconds: { type: "integer", description: "Polling interval in seconds when waiting (default 4).", default: 4 },
      },
    },
  },
  {
    name: "create_draft",
    description:
      "Compose a new email, reply, or forward and save it to the NetEase Drafts folder without sending (requires draft or full mode).",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        account: { type: "string", description: "Account email (optional)." },
        to: { type: "array", items: { type: "string" }, description: "Recipient email addresses." },
        cc: { type: "array", items: { type: "string" }, description: "CC email addresses." },
        bcc: { type: "array", items: { type: "string" }, description: "BCC email addresses." },
        subject: { type: "string", description: "Email subject." },
        body: { type: "string", description: "Plain text body." },
        html_body: { type: "string", description: "Optional HTML body." },
        reply_to_id: { type: "string", description: "Optional message id to reply to (preserves References chain)." },
        reply_all: { type: "boolean", description: "Include original To/Cc when replying.", default: false },
        quote_original: { type: "boolean", description: "Quote original message text when replying.", default: true },
        forward_id: { type: "string", description: "Optional message id to forward." },
        attachments: { type: "array", items: { type: "string" }, description: "Absolute local file paths to attach." },
      },
    },
  },
  {
    name: "send_email",
    description:
      "Send an email or a saved draft via NetEase SMTP (requires full mode). Enforces two-phase confirmation: call without confirmation_token to receive a preview and token, confirm with the user, then call again with confirmation_token.",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        account: { type: "string", description: "Account email (optional)." },
        to: { type: "array", items: { type: "string" }, description: "Recipient email addresses." },
        cc: { type: "array", items: { type: "string" }, description: "CC email addresses." },
        bcc: { type: "array", items: { type: "string" }, description: "BCC email addresses." },
        subject: { type: "string", description: "Email subject." },
        body: { type: "string", description: "Plain text body." },
        html_body: { type: "string", description: "Optional HTML body." },
        reply_to_id: { type: "string", description: "Optional message id to reply to." },
        reply_all: { type: "boolean", description: "Include original To/Cc when replying.", default: false },
        quote_original: { type: "boolean", description: "Quote original text when replying.", default: true },
        forward_id: { type: "string", description: "Optional message id to forward." },
        attachments: { type: "array", items: { type: "string" }, description: "Absolute local file paths to attach." },
        draft_id: { type: "string", description: "Optional saved draft message id to send directly." },
        delete_draft_after_send: {
          type: "boolean",
          description: "Delete original draft after SMTP send succeeds (default true).",
          default: true,
        },
        confirmation_token: {
          type: "string",
          description: "Single-use HMAC confirmation token returned by the preview step.",
        },
      },
    },
  },
  {
    name: "manage_messages",
    description:
      "Batch manage up to 50 messages: mark_read, mark_unread, flag, unflag (draft+ mode), or move/trash (full mode + two-phase confirmation; never permanently deletes).",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["ids", "action"],
      properties: {
        ids: { type: "array", items: { type: "string" }, description: "Opaque message ids (1-50, same account)." },
        action: {
          type: "string",
          enum: ["mark_read", "mark_unread", "flag", "unflag", "move", "trash"],
          description: "Operation to perform.",
        },
        target_folder: { type: "string", description: "Destination folder name (required when action is 'move')." },
        confirmation_token: {
          type: "string",
          description: "Single-use HMAC confirmation token required for 'move' and 'trash'.",
        },
      },
    },
  },
  {
    name: "open_setup_wizard",
    description:
      "Start an ephemeral loopback-only (127.0.0.1) browser setup wizard (auto-opens the browser) with two views: account management (list/add/delete/switch default accounts) and add/update account with per-domain official authorization-code tutorials. Secrets never enter chat.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "selftest",
    description:
      "Zero-configuration offline self-check and demo: verifies protocol parsing (Modified UTF-7, RFC 2047, GB18030), MIME composition, attachment path safety, HMAC confirmation tokens, prompt-injection fences, verification-code extraction, and runs a full offline demo pipeline on bundled sample emails. Requires no mailbox account — use it to confirm the plugin works before any account is configured.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
];

export function createMcpDispatcher(service) {
  const handlers = {
    list_accounts: (args) => service.listAccounts(args),
    list_folders: (args) => service.listFolders(args),
    search_messages: (args) => service.searchMessages(args),
    read_message: (args) => service.readMessage(args),
    get_thread: (args) => service.getThread(args),
    download_attachment: (args) => service.downloadAttachment(args),
    get_verification_code: (args) => service.getVerificationCode(args),
    create_draft: (args) => service.createDraft(args),
    send_email: (args) => service.sendEmail(args),
    manage_messages: (args) => service.manageMessages(args),
    open_setup_wizard: () => service.openSetupWizard(),
    selftest: () => service.selfTest(),
  };

  return async function handleMessage(message) {
    if (!message || typeof message !== "object") return null;
    if (message.id === undefined || message.id === null) return null; // notification

    const id = message.id;
    const method = message.method;

    try {
      if (method === "initialize") {
        const protocolVersion = message.params?.protocolVersion || "2024-11-05";
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
            instructions: SERVER_INSTRUCTIONS,
          },
        };
      }

      if (method === "ping") {
        return { jsonrpc: "2.0", id, result: {} };
      }

      if (method === "tools/list") {
        return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
      }

      if (method === "tools/call") {
        const toolName = message.params?.name;
        const args = message.params?.arguments || {};
        const handler = handlers[toolName];
        if (!handler) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Unknown tool: ${toolName}` },
          };
        }
        try {
          const payload = await handler(args);
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
            },
          };
        } catch (toolErr) {
          const errorBody =
            toolErr instanceof MailError
              ? toolErr.toJSON()
              : { code: "INTERNAL_ERROR", message: toolErr?.message || String(toolErr) };
          return {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: JSON.stringify({ error: errorBody }, null, 2) }],
            },
          };
        }
      }

      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err?.message || "Internal server error" },
      };
    }
  };
}

async function runStdioServer() {
  const service = new MailService();
  const dispatch = createMcpDispatcher(service);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  const shutdown = async () => {
    await service.close();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(
        JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n",
      );
      continue;
    }
    const response = await dispatch(parsed);
    if (response) {
      process.stdout.write(JSON.stringify(response) + "\n");
    }
  }

  await service.close();
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop());
if (isMain) {
  runStdioServer().catch((err) => {
    process.stderr.write(`[netease-mail-assistant] Fatal error: ${err.message}\n`);
    process.exit(1);
  });
}
