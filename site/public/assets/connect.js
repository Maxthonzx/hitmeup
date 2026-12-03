const form = document.querySelector('#signup');
const message = document.querySelector('#message');
const url = document.querySelector('#url');
const backup = document.querySelector('#backup');
form.elements.tz.value = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
let token;

async function post(path, body, credential) {
  const headers = { 'content-type': 'application/json' };
  if (credential) headers.authorization = 'Bearer ' + credential;
  const response = await fetch('/api/v1/' + path, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error' });
  if (response.ok) return response.json();
  const messages = { 400: '请检查名字、称呼和时区。', 409: '这个名字已被使用，请换一个。', 429: '操作较频繁，请稍后再试。' };
  throw new Error(messages[response.status] || '服务暂时不可用，请稍后重试。');
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = form.querySelector('button');
  submit.disabled = true;
  try {
    if (!token) {
      const profile = Object.fromEntries(new FormData(form));
      ({ token } = await post('register', profile));
      form.querySelector('fieldset').disabled = true;
      // A deliberate download lets the owner revoke keys even after closing this page.
      backup.href = URL.createObjectURL(new Blob([JSON.stringify({ ...profile, base: location.origin, token })],
        { type: 'application/json' }));
      backup.hidden = false;
    }
    const result = await post('mcp-keys', {}, token);
    url.value = result.connector_url;
    document.querySelector('#result').hidden = false;
    form.hidden = true;
    message.textContent = '请在关闭页面前备份账户，之后撤销连接器会用到。备份文件也要保密。';
  } catch (error) {
    message.textContent = (token ? '账户已登记，可以再试一次获取网址。' : '') +
      (error instanceof TypeError ? '连接中断，请检查网络。' : error.message);
  } finally {
    submit.disabled = false;
  }
});
document.querySelector('#copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(url.value);
    message.textContent = '已复制连接器网址。';
  } catch {
    url.select();
    message.textContent = '已选中网址，请手动复制。';
  }
});
