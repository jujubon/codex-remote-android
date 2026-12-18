export async function encodeCopilotFiles(files: File[]) {
  if (files.length > 6) throw new Error('每条消息最多添加 6 个附件。');
  if (files.some(file => !file.size)) throw new Error('不能发送空文件，请移除后再试。');
  if (files.reduce((total, file) => total + file.size, 0) > 10 * 1024 * 1024) {
    throw new Error('附件合计不能超过 10 MB。');
  }
  return Promise.all(files.map(file => new Promise<{ name: string; data: string }>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reader.onabort = () => reject(new Error('无法读取附件，请重新选择。'));
    reader.onload = () => {
      const url = String(reader.result);
      resolve({ name: file.name, data: url.slice(url.indexOf(',') + 1) });
    };
    reader.readAsDataURL(file);
  })));
}
