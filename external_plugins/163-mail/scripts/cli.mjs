import { MailService } from "./lib/actions.mjs";
import { startSetupWizard } from "./lib/setup-web.mjs";

const USAGE = `NetEase Mail Assistant CLI

Usage:
  node scripts/cli.mjs setup --web    Launch local 127.0.0.1 setup wizard (account management + add)
  node scripts/cli.mjs accounts       List configured accounts and credential status
  node scripts/cli.mjs doctor         Verify live IMAP (with RFC 2971 ID) and SMTP connectivity
  node scripts/cli.mjs selftest       Offline self-check + demo (no account required)
`;

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === "-h" || cmd === "--help") {
    process.stdout.write(USAGE);
    return;
  }

  if (cmd === "setup") {
    const wizard = await startSetupWizard({ timeoutMs: 10 * 60 * 1000 });
    process.stdout.write(`Local setup wizard is running at:\n  ${wizard.url}\n`);
    process.stdout.write(wizard.opened ? "(浏览器已自动打开)\n" : "(请在浏览器中打开以上链接)\n");
    process.stdout.write(`Expires at ${wizard.expiresAt}; the server exits automatically after a save.\n`);
    // Keep process alive while HTTP server is listening
    await new Promise((resolve) => wizard.server.once("close", resolve));
    return;
  }

  if (cmd === "selftest") {
    const { runSelftest } = await import("./lib/selftest.mjs");
    const report = await runSelftest();
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.ok) process.exitCode = 1;
    return;
  }

  const service = new MailService();
  try {
    if (cmd === "accounts") {
      const data = await service.listAccounts({ check: false });
      process.stdout.write(JSON.stringify(data, null, 2) + "\n");
      return;
    }
    if (cmd === "doctor") {
      const data = await service.listAccounts({ check: true });
      process.stdout.write(JSON.stringify(data, null, 2) + "\n");
      const anyFailed = data.accounts.some((a) => a.check && !a.check.ok);
      if (anyFailed || data.accounts.length === 0) process.exitCode = 1;
      return;
    }
    process.stderr.write(`Unknown command: ${cmd}\n\n${USAGE}`);
    process.exitCode = 2;
  } finally {
    await service.close();
  }
}

main().catch((err) => {
  process.stderr.write(`Error: ${err.message}\n`);
  if (err.hint) process.stderr.write(`Hint: ${err.hint}\n`);
  process.exitCode = 1;
});
