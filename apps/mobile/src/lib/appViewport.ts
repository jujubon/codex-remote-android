// The Android shell owns page scale. Keep the browser version zoomable and
// retain the shared viewport's keyboard resize and display cutout policies.
export function configureAppViewport(platform: string, page: Document = document) {
  if (platform !== 'android') return;
  page.documentElement.dataset.androidApp = '';
  const viewport = page.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!viewport) return;
  const existing = viewport.content.split(',').map(value => value.trim()).filter(value =>
    value && !/^(minimum-scale|maximum-scale|user-scalable)\s*=/i.test(value));
  viewport.content = [...existing, 'minimum-scale=1', 'maximum-scale=1', 'user-scalable=no'].join(', ');
}
