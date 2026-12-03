import { registerPlugin } from '@capacitor/core';

/**
 * Native Vault plugin (android/.../vault/VaultPlugin.kt): the fingerprint-bound signing key, the prompt, screenshot
 * blocking, on-device OCR, sensitive clipboard, "show card" brightness, sharing a PDF. App only (see lib/platform.js).
 * NEVER await or return this object itself (a Capacitor plugin answers "then" like any method): call its methods.
 */
export const Vault = registerPlugin('Vault');
