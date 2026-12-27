const tls = require('tls');
const crypto = require('crypto');

// Отправка писем через SMTP Gmail (порт 465, TLS).
// Данные берутся только из переменных окружения ECL_SMTP_HOST / ECL_SMTP_PORT / ECL_SMTP_USER / ECL_SMTP_PASS.
const SMTP = {
  host: process.env.ECL_SMTP_HOST || 'smtp.gmail.com',
  port: Number(process.env.ECL_SMTP_PORT || 465),
  user: process.env.ECL_SMTP_USER || '',
  pass: process.env.ECL_SMTP_PASS || '',
  fromName: 'EclipseLauncher',
};

function encodeWord(s) {
  const str = String(s || '');
  if (/^[\x20-\x7e]*$/.test(str)) return str;
  return '=?UTF-8?B?' + Buffer.from(str, 'utf8').toString('base64') + '?=';
}

function wrap76(b64) {
  return b64.replace(/.{1,76}/g, '$&\r\n').replace(/\r\n$/, '');
}

function buildMessage({ to, subject, text, html }) {
  const headers = [
    'From: ' + encodeWord(SMTP.fromName) + ' <' + SMTP.user + '>',
    'To: <' + to + '>',
    'Subject: ' + encodeWord(subject),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + crypto.randomBytes(10).toString('hex') + '@eclipselauncher.local>',
    'MIME-Version: 1.0',
  ];
  if (html) {
    const boundary = 'ecl_' + crypto.randomBytes(10).toString('hex');
    headers.push('Content-Type: multipart/alternative; boundary="' + boundary + '"');
    const part = (type, content) => '--' + boundary + '\r\nContent-Type: ' + type + '; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + wrap76(Buffer.from(content, 'utf8').toString('base64'));
    return headers.join('\r\n') + '\r\n\r\n' + part('text/plain', text) + '\r\n' + part('text/html', html) + '\r\n--' + boundary + '--';
  }
  headers.push('Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64');
  return headers.join('\r\n') + '\r\n\r\n' + wrap76(Buffer.from(text, 'utf8').toString('base64'));
}

function sendMail(opts) {
  const to = String((opts && opts.to) || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) return Promise.reject(new Error('Неверный адрес получателя'));
  if (!SMTP.user || !SMTP.pass) return Promise.reject(new Error('Почта не настроена: задайте ECL_SMTP_USER и ECL_SMTP_PASS'));
  return new Promise((resolve, reject) => {
    let done = false;
    let buf = '';
    let curLines = [];
    const pending = [];
    const waiters = [];

    const socket = tls.connect({ host: SMTP.host, port: SMTP.port, servername: SMTP.host });
    socket.setTimeout(25000);

    const fail = (e) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch {}
      reject(e instanceof Error ? e : new Error(String(e)));
    };

    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        curLines.push(line);
        if (line.length >= 4 && line[3] === ' ') {
          const resp = { code: parseInt(line.slice(0, 3), 10), text: curLines.join('\n') };
          curLines = [];
          if (waiters.length) waiters.shift()(resp);
          else pending.push(resp);
        }
      }
    });
    socket.on('error', (e) => fail(new Error('Нет связи с почтой (' + e.message + ')')));
    socket.on('timeout', () => fail(new Error('Почта не отвечает (таймаут)')));
    socket.on('close', () => { if (!done) fail(new Error('Почтовый сервер закрыл соединение')); });

    const next = () => (pending.length ? Promise.resolve(pending.shift()) : new Promise((r) => waiters.push(r)));
    const write = (s) => socket.write(s + '\r\n');
    const cmd = async (line, okCodes) => {
      if (line !== null) write(line);
      const r = await next();
      if (okCodes && !okCodes.includes(r.code)) {
        const last = r.text.split('\n').pop() || '';
        throw new Error('Почта отклонила запрос (SMTP ' + r.code + ': ' + last + ')');
      }
      return r;
    };

    (async () => {
      try {
        const greet = await next();
        if (greet.code !== 220) throw new Error('SMTP: ' + greet.text.split('\n').pop());
        await cmd('EHLO eclipselauncher.local', [250]);
        await cmd('AUTH LOGIN', [334]);
        await cmd(Buffer.from(SMTP.user, 'utf8').toString('base64'), [334]);
        await cmd(Buffer.from(SMTP.pass, 'utf8').toString('base64'), [235]);
        await cmd('MAIL FROM:<' + SMTP.user + '>', [250]);
        await cmd('RCPT TO:<' + to + '>', [250, 251]);
        await cmd('DATA', [354]);
        const msg = buildMessage({ ...opts, to });
        socket.write(msg + '\r\n.\r\n');
        const after = await next();
        if (after.code !== 250) throw new Error('Письмо не принято (SMTP ' + after.code + ')');
        write('QUIT');
        if (done) return;
        done = true;
        socket.end();
        resolve({ ok: true });
      } catch (e) {
        fail(e);
      }
    })();
  });
}

module.exports = { sendMail, SMTP };
