// Email notifications, for a deployment that has them (NOTIFY_FROM and NOTIFY_TO in its file, see
// docs/deploying.md). Without them the generated config has no queue, no timer and no email
// binding, so neither hook below is ever called.
//
// Two things start a look for new alerts (server/notify/digest.ts): a message on the deployment's
// queue, which the receiver sends a moment after it stores an alert, and a timer once a minute,
// which catches what a message missed. Neither is a request, so the door and the guard
// (server/middleware/) do not come into it. Nitro runs both hooks inside waitUntil; a message is
// acknowledged as soon as the hook starts, which is all a doorbell needs.

import { notifyEnv, runDigest } from '../notify/digest'

async function look(env: unknown): Promise<void> {
  const ready = notifyEnv(env as Parameters<typeof notifyEnv>[0])
  if (!ready) return
  try {
    await runDigest(ready, Math.floor(Date.now() / 1000))
  } catch (error) {
    // the database, most likely; the next minute tries again
    console.error('notify failed:', error instanceof Error ? error.message : String(error))
  }
}

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('cloudflare:scheduled', ({ env }) => look(env))
  nitroApp.hooks.hook('cloudflare:queue', ({ env }) => look(env))
})
