// What the web read-only copy may keep (2.15.0). Pure, so a test can pin it down.
// Allowed: the user's own notes, lists, projects. Never: the Vault, accounts, push, the capture key, admin / archive data, media.
const ALLOW = [/^\/quick(\/|$|\?)/, /^\/projects(\/|$|\?)/, /^\/shared(\/|$|\?)/, /^\/appearance$/, /^\/actions(\/|$|\?)/, /^\/find(\/|$|\?)/, /^\/errands(\/|$|\?)/, /^\/places(\/|$|\?)/, /^\/notify-settings$/, /^\/location-reminders(\/|$|\?)/];
const DENY = /\/(audio|media|attachments|thumb|export|file|files)(\/|$|\?)|^\/(vault|auth|push|shortcut|admin|updates|events|recordings|search|stats|sync)(\/|$)/;

export const cacheable = (url = '') => {
  const path = String(url).split('?')[0].replace(/^\/api(?=\/)/, '');
  return ALLOW.some(re => re.test(path)) && !DENY.test(path);
};
