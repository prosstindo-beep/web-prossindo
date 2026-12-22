package app.prossindo.admin;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

public class ProssFcmService extends FirebaseMessagingService {
    @Override public void onNewToken(String token) { FcmRegistrar.register(this); }
    @Override public void onMessageReceived(RemoteMessage message) {
        String title = message.getNotification() != null ? message.getNotification().getTitle() : "PROSS INDO";
        String body = message.getNotification() != null ? message.getNotification().getBody() : "";
        String url = message.getData().getOrDefault("url", "/");
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(new NotificationChannel("prossindo_admin", "Pemberitahuan Admin", NotificationManager.IMPORTANCE_HIGH));
        }
        Intent intent = new Intent(this, MainActivity.class).putExtra("start_url", url)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pending = PendingIntent.getActivity(this, url.hashCode(), intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        manager.notify(url.hashCode(), new NotificationCompat.Builder(this, "prossindo_admin")
            .setSmallIcon(R.drawable.ic_launcher).setContentTitle(title).setContentText(body)
            .setAutoCancel(true).setContentIntent(pending).build());
    }
}
