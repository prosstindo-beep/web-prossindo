package app.prossindo.admin;

import android.content.Context;
import android.webkit.CookieManager;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Mendaftarkan token FCM memakai cookie sesi admin yang sudah login.
 *  Server menentukan admin + tenant dari sesi; APK tidak mengirim tenant. */
public final class FcmRegistrar {
    private FcmRegistrar() {}
    public static void register(Context context) {
        FirebaseMessaging.getInstance().getToken().addOnSuccessListener(token -> {
            String cookie = CookieManager.getInstance().getCookie("https://prossindo.vercel.app");
            if (cookie == null || cookie.isEmpty()) return; // belum login; dicoba lagi setelah halaman dimuat
            new Thread(() -> postToken(cookie, token)).start();
        });
    }
    static void postToken(String cookie, String token) {
        try {
            HttpURLConnection conn = (HttpURLConnection) new URL("https://prossindo.vercel.app/api/push/fcm/register").openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000); conn.setReadTimeout(10000);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Origin", "https://prossindo.vercel.app");
            conn.setRequestProperty("Cookie", cookie);
            conn.setDoOutput(true);
            String body = "{\"token\":\"" + token.replace("\\", "\\\\").replace("\"", "\\\"") + "\"}";
            try (OutputStream out = conn.getOutputStream()) { out.write(body.getBytes(StandardCharsets.UTF_8)); }
            conn.getResponseCode();
            conn.disconnect();
        } catch (Exception ignored) {}
    }
}
