import {
  CDP_PORT,
  PROFILE_DIR,
  SAER_LOGIN_URL,
  isCdpUp,
  launchDedicatedChrome,
} from "./chrome.js";
import { logger } from "./logger.js";

async function main(): Promise<void> {
  if (await isCdpUp()) {
    logger.info("Dedicated SAER.PK Chrome is already running", {
      cdpPort: CDP_PORT,
      profileDir: PROFILE_DIR,
      url: SAER_LOGIN_URL,
    });
    process.stderr.write(
      `\nDedicated Chrome is already running on CDP :${CDP_PORT}.\n` +
        `Sign into ${SAER_LOGIN_URL} (including Google Authenticator 2FA) in that window, then run \`npm run discover\`.\n`,
    );
    return;
  }

  logger.info("Launching dedicated Chrome for manual SAER.PK 2FA login", {
    cdpPort: CDP_PORT,
    profileDir: PROFILE_DIR,
  });
  await launchDedicatedChrome(SAER_LOGIN_URL);
  process.stderr.write(
    `\nOpened dedicated Chrome on CDP :${CDP_PORT} (${PROFILE_DIR}).\n` +
      `1. Sign into ${SAER_LOGIN_URL} manually (including Google Authenticator 2FA).\n` +
      `2. Verify you land on https://agent.saer.pk/umrah-packages.\n` +
      `3. Keep Chrome open and run \`npm run discover\`.\n`,
  );
}

main().catch((err: unknown) => {
  logger.error("Failed to launch SAER.PK login Chrome", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
