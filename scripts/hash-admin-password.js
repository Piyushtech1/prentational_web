import bcrypt from 'bcryptjs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';

function readHiddenTwice() {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
      reject(new Error('Run this command from an interactive terminal.'));
      return;
    }
    let first = '';
    let value = '';
    let confirming = false;
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    const finish = (error, result) => {
      process.stdin.removeListener('keypress', onKeypress);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write('\n');
      if (error) reject(error);
      else resolve(result ?? value);
    };
    const onKeypress = (character, key = {}) => {
      if (key.ctrl && key.name === 'c') return finish(new Error('Cancelled.'));
      if (key.name === 'return' || key.name === 'enter') {
        if (!confirming) {
          first = value;
          value = '';
          confirming = true;
          process.stdout.write('\nConfirm password (input hidden): ');
          return;
        }
        return finish(null, [first, value]);
      }
      if (key.name === 'backspace') {
        if (value) { value = value.slice(0, -1); process.stdout.write('\b \b'); }
        return;
      }
      if (character && !key.ctrl && !key.meta) { value += character; process.stdout.write('*'); }
    };
    process.stdout.write('New admin password (input hidden): ');
    process.stdin.on('keypress', onKeypress);
  });
}

try {
  const [password, confirmation] = await readHiddenTwice();
  const byteLength = Buffer.byteLength(password, 'utf8');
  if (password !== confirmation) throw new Error('Passwords did not match. No hash was created.');
  if (byteLength < 8 || byteLength > 72) throw new Error('Use a password between 8 and 72 UTF-8 bytes.');
  const hash = await bcrypt.hash(password, 12);
  const envPath = path.resolve(process.cwd(), '.env');
  const envText = await readFile(envPath, 'utf8');
  const newline = envText.includes('\r\n') ? '\r\n' : '\n';
  const lines = envText.split(/\r?\n/);
  const hashLine = lines.findIndex((line) => /^\s*ADMIN_PASSWORD_HASH\s*=/.test(line));
  if (hashLine >= 0) lines[hashLine] = `ADMIN_PASSWORD_HASH=${hash}`;
  else lines.push(`ADMIN_PASSWORD_HASH=${hash}`);
  await writeFile(envPath, lines.join(newline), 'utf8');
  process.stdout.write('Updated ADMIN_PASSWORD_HASH in .env. Restart the server to use the new password.\n');
} catch (error) {
  process.stderr.write(`${error.code === 'ENOENT' ? 'Create .env from .env.example first.' : error.message}\n`);
  process.exitCode = 1;
}
