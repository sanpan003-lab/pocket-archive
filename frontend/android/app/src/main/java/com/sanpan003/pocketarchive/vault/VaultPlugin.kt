package com.sanpan003.pocketarchive.vault

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import android.view.WindowManager
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.fragment.app.FragmentActivity
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import com.sanpan003.pocketarchive.BuildConfig
import java.io.File
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/**
 * The Vault's phone side (2.14.0): the biometric-bound signing key, the prompt, screenshot blocking, on-device text
 * recognition, the sensitive clipboard, "show card" mode and sharing an exported PDF. Nothing here touches the network.
 *
 * Unlock proof: an EC key in the Android Keystore that can only sign after a fingerprint / face / device PIN
 * (setUserAuthenticationRequired). The server stores its public key and verifies a signature over a fresh nonce, so a
 * stolen device token alone can never open the Vault.
 */
@CapacitorPlugin(name = "Vault")
class VaultPlugin : Plugin() {
    companion object {
        private const val ALIAS = "pa_vault_unlock_key"
        private const val PREFS = "vault_native"
        private const val CLIP_CLEAR_MS = 30_000L
        /** Vault screens are showing: FLAG_SECURE must stay on (LockScreen.applySecure respects this) */
        @Volatile var secureWanted = false
    }

    private val main = Handler(Looper.getMainLooper())
    private val prefs get() = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Debug builds only: `adb shell run-as … ` can't touch the sensor, so the device test uses a key that signs without a prompt */
    private val testMode get() = BuildConfig.DEBUG && prefs.getBoolean("testMode", false)

    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun keyExists() = runCatching { keyStore().containsAlias(ALIAS) }.getOrDefault(false)

    private fun authenticators() =
        if (Build.VERSION.SDK_INT >= 30) BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL
        else BiometricManager.Authenticators.BIOMETRIC_STRONG

    @PluginMethod
    fun capabilities(call: PluginCall) {
        val can = BiometricManager.from(context).canAuthenticate(authenticators())
        call.resolve(JSObject().put("biometric", can == BiometricManager.BIOMETRIC_SUCCESS).put("keyExists", keyExists())
            .put("testMode", testMode).put("debug", BuildConfig.DEBUG).put("sdk", Build.VERSION.SDK_INT))
    }

    /** Debug builds only (rejected in release): sign without a prompt so the flow can be exercised over adb */
    @PluginMethod
    fun setTestMode(call: PluginCall) {
        if (!BuildConfig.DEBUG) return call.reject("Not available in this build")
        prefs.edit().putBoolean("testMode", call.getBoolean("on") == true).apply()
        runCatching { keyStore().deleteEntry(ALIAS) } // a key made in the other mode can't be reused
        call.resolve()
    }

    /** Create (replace) the biometric-bound key → its public key (X.509 / SPKI, base64) for the server */
    @PluginMethod
    fun enrollKey(call: PluginCall) {
        try {
            runCatching { keyStore().deleteEntry(ALIAS) }
            val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .apply {
                    if (!testMode) {
                        setUserAuthenticationRequired(true)
                        if (Build.VERSION.SDK_INT >= 30) setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
                        else @Suppress("DEPRECATION") setUserAuthenticationValidityDurationSeconds(-1)
                        setInvalidatedByBiometricEnrollment(true) // a new fingerprint added → the old key stops working
                    }
                }.build()
            val pair = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").apply { initialize(spec) }.generateKeyPair()
            call.resolve(JSObject().put("publicKey", Base64.encodeToString(pair.public.encoded, Base64.NO_WRAP)))
        } catch (e: Exception) {
            call.reject("Couldn't create the fingerprint key: ${e.message}")
        }
    }

    private fun prompt(title: String, crypto: BiometricPrompt.CryptoObject?, onOk: (BiometricPrompt.AuthenticationResult) -> Unit, onFail: (String, Boolean) -> Unit) {
        val act = activity as? FragmentActivity ?: return onFail("The screen isn't ready", false)
        act.runOnUiThread {
            val info = BiometricPrompt.PromptInfo.Builder().setTitle(title).setSubtitle("Pocket Archive Vault")
                .setAllowedAuthenticators(authenticators())
                .apply { if (Build.VERSION.SDK_INT < 30) setNegativeButtonText("Cancel") }
                .setConfirmationRequired(false).build()
            val bp = BiometricPrompt(act, ContextCompat.getMainExecutor(act), object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = onOk(result)
                override fun onAuthenticationError(code: Int, msg: CharSequence) {
                    val cancelled = code == BiometricPrompt.ERROR_USER_CANCELED || code == BiometricPrompt.ERROR_NEGATIVE_BUTTON || code == BiometricPrompt.ERROR_CANCELED
                    onFail(msg.toString(), cancelled)
                }
            })
            if (crypto != null) bp.authenticate(info, crypto) else bp.authenticate(info)
        }
    }

    /** Sign the server's nonce after the biometric prompt → base64 DER signature */
    @PluginMethod
    fun signChallenge(call: PluginCall) {
        val nonce = Base64.decode(call.getString("nonce") ?: return call.reject("nonce?"), Base64.DEFAULT)
        val sig = try {
            Signature.getInstance("SHA256withECDSA").apply { initSign(keyStore().getKey(ALIAS, null) as? PrivateKey ?: return call.reject("No fingerprint key on this phone", "NO_KEY")) }
        } catch (e: KeyPermanentlyInvalidatedException) {
            return call.reject("Your fingerprints changed: set up the Vault on this phone again", "KEY_INVALIDATED")
        } catch (e: Exception) {
            return call.reject("Couldn't use the fingerprint key: ${e.message}", "NO_KEY")
        }
        if (testMode) { // debug test builds only (see setTestMode)
            sig.update(nonce)
            return call.resolve(JSObject().put("signature", Base64.encodeToString(sig.sign(), Base64.NO_WRAP)))
        }
        prompt(call.getString("title") ?: "Open the Vault", BiometricPrompt.CryptoObject(sig),
            onOk = { r ->
                try {
                    val s = r.cryptoObject?.signature ?: return@prompt call.reject("No signature")
                    s.update(nonce)
                    call.resolve(JSObject().put("signature", Base64.encodeToString(s.sign(), Base64.NO_WRAP)))
                } catch (e: Exception) { call.reject("Couldn't sign: ${e.message}") }
            },
            onFail = { msg, cancelled -> call.reject(msg, if (cancelled) "CANCELLED" else "FAILED") })
    }

    /** Offline: the same prompt without a server (the cached Vault opens behind it) */
    @PluginMethod
    fun authenticate(call: PluginCall) {
        if (testMode) return call.resolve(JSObject().put("ok", true))
        prompt(call.getString("title") ?: "Open the Vault", null,
            onOk = { call.resolve(JSObject().put("ok", true)) },
            onFail = { msg, cancelled -> call.reject(msg, if (cancelled) "CANCELLED" else "FAILED") })
    }

    /** Screenshots and the Recents thumbnail are blocked while Vault screens are up */
    @PluginMethod
    fun setSecure(call: PluginCall) {
        val on = call.getBoolean("on") == true
        secureWanted = on
        activity?.runOnUiThread {
            if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            else if (!com.sanpan003.pocketarchive.quick.AppLock.let { it.enabled(context) && it.secure(context) }) activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
        call.resolve()
    }

    /** On-device text recognition (bundled model, no network): { image: base64 } → { text, lines } */
    @PluginMethod
    fun ocr(call: PluginCall) {
        Thread {
            try {
                val bytes = Base64.decode(call.getString("image") ?: throw IllegalArgumentException("image?"), Base64.DEFAULT)
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }.also { BitmapFactory.decodeByteArray(bytes, 0, bytes.size, it) }
                var sample = 1
                while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 2600) sample *= 2
                val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
                    ?: throw IllegalArgumentException("Not an image")
                TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS).process(InputImage.fromBitmap(bmp, 0))
                    .addOnSuccessListener { t ->
                        val lines = JSArray()
                        t.textBlocks.forEach { b -> b.lines.forEach { lines.put(it.text) } }
                        bmp.recycle()
                        call.resolve(JSObject().put("text", t.text).put("lines", lines))
                    }
                    .addOnFailureListener { e -> call.reject("Text recognition failed: ${e.message}") }
            } catch (e: Exception) {
                call.reject(e.message ?: "Text recognition failed")
            }
        }.start()
    }

    /** Copy and mark the clip sensitive (hidden in the clipboard preview, Android 13+); clear it after 30 s */
    @PluginMethod
    fun copySensitive(call: PluginCall) {
        val text = call.getString("text") ?: return call.reject("text?")
        val cm = context.getSystemService(ClipboardManager::class.java)
        val clip = ClipData.newPlainText("", text)
        if (Build.VERSION.SDK_INT >= 33) clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
        cm.setPrimaryClip(clip)
        main.postDelayed({
            // only if the clipboard still holds what we put there
            val now = runCatching { cm.primaryClip?.getItemAt(0)?.text?.toString() }.getOrNull()
            if (now == null || now == text) {
                if (Build.VERSION.SDK_INT >= 28) cm.clearPrimaryClip() else cm.setPrimaryClip(ClipData.newPlainText("", ""))
            }
        }, CLIP_CLEAR_MS)
        call.resolve(JSObject().put("clearsInSec", CLIP_CLEAR_MS / 1000))
    }

    /** "Show card": full brightness and the screen kept on, restored when switched off */
    @PluginMethod
    fun showCard(call: PluginCall) {
        val on = call.getBoolean("on") == true
        activity?.runOnUiThread {
            val w = activity.window
            val lp = w.attributes
            lp.screenBrightness = if (on) 1f else WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
            w.attributes = lp
            if (on) w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else w.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
        call.resolve()
    }

    /** Share an exported PDF (unencrypted by nature: the web layer warned first). Older exports are deleted first. */
    @PluginMethod
    fun shareFile(call: PluginCall) {
        try {
            val dir = File(context.cacheDir, "vault-export")
            dir.deleteRecursively()
            dir.mkdirs()
            val name = (call.getString("name") ?: "document.pdf").replace(Regex("[^A-Za-z0-9._ -]"), "_").take(60)
            val file = File(dir, name)
            file.writeBytes(Base64.decode(call.getString("base64") ?: throw IllegalArgumentException("base64?"), Base64.DEFAULT))
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            val send = Intent(Intent.ACTION_SEND).setType(call.getString("mime") ?: "application/pdf").putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            activity.startActivity(Intent.createChooser(send, "Share document (not encrypted)").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            call.resolve()
        } catch (e: Exception) {
            call.reject(e.message ?: "Couldn't share the file")
        }
    }

    override fun handleOnDestroy() {
        File(context.cacheDir, "vault-export").deleteRecursively()
        super.handleOnDestroy()
    }
}
