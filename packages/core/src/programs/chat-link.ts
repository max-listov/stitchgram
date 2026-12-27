import { bareName } from '../activity/peers';

/** Telegram has no link to a small group. A private channel opens at its last message. */
export function chatLink(target: string, username: string | null): string | null {
  const name = username ?? bareName(target);
  if (/^[a-z]\w{3,31}$/i.test(name)) return `tg://resolve?domain=${name}`;
  if (/^[1-9]\d{0,19}$/.test(name)) return `tg://openmessage?user_id=${name}`;
  const channel = /^-100(\d{1,20})$/.exec(name)?.[1];
  return channel ? `tg://privatepost?channel=${channel}&post=999999999` : null;
}

/** Runs `open`. A Mac without an app for the link answers with an error, and nothing was shown. */
export const openOnMac = async (...args: string[]) =>
  (await Bun.spawn(['/usr/bin/open', ...args], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  }).exited) === 0;
