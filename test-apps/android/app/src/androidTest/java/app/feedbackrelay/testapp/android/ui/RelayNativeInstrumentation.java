package app.feedbackrelay.testapp.android.ui;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.graphics.drawable.BitmapDrawable;
import android.media.MediaMetadataRetriever;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.ImageView;
import android.widget.TextView;
import android.widget.VideoView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;

/** Test-only framework UI checks against the installed Maven consumer. No SDK hooks. */
public final class RelayNativeInstrumentation extends Instrumentation {
    private static final String APP = "app.feedbackrelay.testapp.android";
    private static final String JSON = "Nested JSON: 0, false, null, array";
    private UiAutomation automation;
    private ActivityMonitor activities;
    private int passed;

    @Override public void onCreate(Bundle arguments) { super.onCreate(arguments); start(); }

    @Override public void onStart() {
        Bundle result = new Bundle(); result.putInt("relayProcessId", android.os.Process.myPid()); sendStatus(0, result);
        try {
            waitForIdleSync(); automation = getUiAutomation();
            AccessibilityServiceInfo service = automation.getServiceInfo(); service.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS; automation.setServiceInfo(service);
            activities = addMonitor(APP + ".MainActivity", null, false);
            startActivitySync(launch()); waitText("Ready for relay contact", 15000);

            JSONObject body = send("Send data").getJSONObject("submission");
            JSONObject sdk = body.getJSONObject("sdk"), data = body.getJSONObject("data"), device = body.getJSONObject("device");
            check("relay-android".equals(sdk.getString("name")) && "0.1.1".equals(sdk.getString("version")) && "android".equals(sdk.getString("platform")), "Published Maven SDK version 0.1.1");
            check("Android".equals(device.getString("osName")) && device.getLong("memoryTotalBytes") > 0, "Native diagnostics");
            check(data.getInt("count") == 0 && !data.getBoolean("enabled") && data.isNull("empty") && data.getJSONArray("items").length() == 5, "Exact nested JSON values");
            check(body.getJSONObject("screenshot").getLong("byteSize") > 0, "PNG reached the server");
            waitFor(() -> main(() -> views().stream().anyMatch(view -> view instanceof ImageView && "Actual collected screenshot".equals(String.valueOf(view.getContentDescription())) && ((ImageView) view).getDrawable() instanceof BitmapDrawable)), "Local PNG preview", 10000);
            if (device.has("batteryLevel")) {
                double level = device.getDouble("batteryLevel"); check(level >= 0 && level <= 1, "Battery fraction");
                waitText("Battery (last collected report): " + Math.round(level * 100) + "%", 5000);
            } else waitText("Battery (last collected report): Unavailable", 5000);
            pass("Maven version, nested JSON, diagnostics, battery and local/uploaded PNG");

            choose("String"); body = send("Send data").getJSONObject("submission");
            check("data".equals(body.getString("kind")) && "Synthetic feedback from Android".equals(body.getString("data")), "String remains exact data");
            choose("Error with cause (auto)"); body = send("Send data").getJSONObject("submission");
            check("diagnostic".equals(body.getString("kind")) && "error".equals(body.getJSONObject("data").getString("type")), "Throwable normalization");
            check(body.getJSONObject("data").toString().contains("Synthetic cause"), "Error cause preserved");
            choose("Object with cycle (auto)"); body = send("Send data").getJSONObject("submission");
            check("#".equals(body.getJSONObject("data").getJSONObject("value").getJSONObject("self").getString("$ref")), "Circular reference marker");
            check(!body.toString().contains("synthetic-secret"), "Diagnostic redaction");
            pass("Strings, errors with causes and circular objects");

            choose("Multipart: text, repeated tags, file"); JSONObject row = send("Send data"); body = row.getJSONObject("submission");
            check("multipart".equals(row.getString("encoding")), "Multipart transport");
            check(body.getJSONObject("data").getJSONArray("tag").toString().equals("[\"android\",\"synthetic\"]"), "Repeated text fields");
            JSONObject file = body.getJSONArray("attachments").getJSONObject(0);
            check(body.getJSONArray("attachments").length() == 1 && "sample.txt".equals(file.getString("name")) && "text/plain".equals(file.getString("mimeType")) && file.getLong("byteSize") == 6, "File descriptor");
            check(hex(MessageDigest.getInstance("SHA-256").digest("Relay\n".getBytes(StandardCharsets.UTF_8))).equals(file.getString("sha256")), "Exact multipart file bytes");
            pass("Multipart repeated fields and exact file bytes");

            choose(JSON); setSwitch("Allow screenshot or replay for this send", false);
            check(!send("Send data").getJSONObject("submission").has("screenshot"), "Local screenshot prohibition");
            setSwitch("Allow screenshot or replay for this send", true);
            setSwitch("Secure window (prevents screenshot capture)", true);
            check(!send("Send data").getJSONObject("submission").has("screenshot"), "Protected window cannot be captured");
            setSwitch("Secure window (prevents screenshot capture)", false);
            setSwitch("Omit Activity", true);
            check(!send("Send data").getJSONObject("submission").has("screenshot"), "Missing capture host still delivers data");
            setSwitch("Omit Activity", false);
            pass("Screenshot restriction, protected content and absent Activity");

            connect("fail-once"); tap("Send data"); waitText("delivery:", 20000);
            String failed = deliveryResult().getString("submissionId");
            check(failed.equals(send("Retry failed submission").getJSONObject("submission").getString("submissionId")), "Retry keeps original submission ID");
            connect("wait"); tap("Send data"); waitText("Sending ", 10000); tap("Cancel pending send"); waitText("cancelled:", 10000);
            pass("Catchable delivery failure, same-ID retry and cancellation");

            connect("diagnostic"); body = send("Send data").getJSONObject("submission");
            check("synthetic-demo-user".equals(body.getJSONObject("context").getString("userId")), "Initial custom context");
            tap("Clear context"); body = send("Send data").getJSONObject("submission"); check(body.getJSONObject("context").length() == 0, "Context clearing");
            setSwitch("Replace context for this send", true);
            body = send("Send data").getJSONObject("submission"); check("one-send".equals(body.getJSONObject("context").getString("scope")) && !body.getJSONObject("context").has("userId"), "Per-send context replacement");
            setSwitch("Replace context for this send", false); tap("Set demo context"); tap("Test non-finite context"); waitText("Non-finite context rejected", 5000);
            check("synthetic-demo-user".equals(send("Send data").getJSONObject("submission").getJSONObject("context").getString("userId")), "Invalid context preserves earlier values");
            connect("contact"); check("contact".equals(send("Send data").getString("relayId")), "New client destination");
            pass("Multiple relays, context replacement, clearing and validation");

            setText("Test server URL", "http://127.0.0.1:1"); setSwitch("Record local replay (last 10 seconds)", true); setText("Replay FPS: auto or 1–10", "1"); tap("Apply connection"); waitText("Ready for relay contact", 10000);
            waitText("Fixed · 1 FPS", 15000); SystemClock.sleep(2800); int requests = state().getJSONArray("requests").length();
            tap("Preview recording without sending"); waitText("Local video:", 20000);
            File preview = localVideo(); verifyVideo(preview);
            int position = main(() -> video().getCurrentPosition());
            waitFor(() -> main(() -> video().isPlaying() && video().getCurrentPosition() > position + 100), "Actual local VideoView playback", 10000);
            check(state().getJSONArray("requests").length() == requests, "Offline preview makes no server request");
            setText("Test server URL", "http://127.0.0.1:8787"); setText("Replay FPS: auto or 1–10", "auto"); tap("Apply connection"); waitText("Ready for relay contact", 10000);
            check(!preview.exists(), "Reconnect releases the host preview copy");
            waitFor(() -> main(() -> views().stream().filter(view -> view instanceof TextView).anyMatch(view -> ((TextView) view).getText().toString().matches("Auto · [1-5] FPS"))), "Automatic FPS target between one and five", 15000);
            SystemClock.sleep(2800);
            body = send("Send data").getJSONObject("submission"); check(!body.has("screenshot"), "Replay replaces PNG"); assertReplay(body.getString("submissionId"));
            rotate(); check(localVideos().length == 0, "Rotation clears host video copies");
            SystemClock.sleep(2500); tap("Preview recording without sending"); waitText("Local video:", 20000); verifyVideo(localVideo());
            check(automation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME), "Background app");
            waitFor(() -> localVideos().length == 0, "Background preview cleanup", 5000);
            getTargetContext().startActivity(launch()); waitFor(() -> main(() -> activity().hasWindowFocus()), "Foreground app", 10000);
            tap("Clear replay history"); waitText("Replay history cleared.", 5000);
            tap("Destroy replay recorder"); waitText("Replay recorder destroyed.", 5000);
            body = send("Send data").getJSONObject("submission"); check(!body.has("screenshot"), "Destroyed replay does not restore PNG");
            check(replay(body.getString("submissionId")) == null, "Destroyed recorder starts no attachment");
            tap("Destroy client"); tap("Set demo context"); tap("Clear context");
            check(main(() -> activity().hasWindowFocus()), "Context controls after destruction do not crash the app");
            setSwitch("Record local replay (last 10 seconds)", false); tap("Apply connection"); waitText("Ready for relay contact", 10000);
            check(send("Send data").getJSONObject("submission").has("screenshot"), "Reconnected client remains usable");
            pass("Offline MP4 playback, accepted replay, rotation/background cleanup and destruction");

            result.putInt("relayTestsPassed", passed); finish(Activity.RESULT_OK, result);
        } catch (Throwable error) {
            result.putString("relayFailure", android.util.Log.getStackTraceString(error));
            result.putString("relayStatus", safeStatus()); finish(Activity.RESULT_CANCELED, result);
        }
    }

    private Intent launch() { return Intent.makeMainActivity(new ComponentName(APP, APP + ".MainActivity")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT); }
    private Activity activity() { return activities.getLastActivity(); }
    private void connect(String relay) { setText("Relay ID", relay); tap("Apply connection"); waitText("Ready for relay " + relay, 10000); }
    private void choose(String item) { tap("Data example"); tap(item); }

    private JSONObject send(String control) throws Exception {
        Set<String> before = new HashSet<>(); JSONArray previous = state().getJSONArray("submissions");
        for (int i = 0; i < previous.length(); i++) before.add(previous.getJSONObject(i).getJSONObject("submission").getString("submissionId"));
        tap(control); long deadline = SystemClock.uptimeMillis() + 25000;
        while (SystemClock.uptimeMillis() < deadline) {
            JSONArray rows = state().getJSONArray("submissions");
            for (int i = rows.length() - 1; i >= 0; i--) {
                JSONObject row = rows.getJSONObject(i), body = row.getJSONObject("submission"); String id = body.getString("submissionId");
                if (!before.contains(id) && body.optJSONObject("app") != null && APP.equals(body.getJSONObject("app").optString("id"))) {
                    waitText("Accepted by the service: " + id, 10000); return row;
                }
            }
            SystemClock.sleep(150);
        }
        throw new AssertionError("No accepted native submission after " + control + ". " + safeStatus());
    }

    private void assertReplay(String id) throws Exception {
        long deadline = SystemClock.uptimeMillis() + 35000;
        while (SystemClock.uptimeMillis() < deadline) {
            JSONObject row = replay(id);
            if (row != null && !"pending".equals(row.getString("status"))) {
                check("ready".equals(row.getString("status")), "Expected real replay video, received " + row);
                JSONObject video = row.getJSONObject("video");
                check("video/mp4".equals(video.getString("mimeType")) && video.getLong("byteSize") > 0, "Uploaded MP4 descriptor");
                check(video.getDouble("durationMs") > 0 && video.getDouble("durationMs") <= 10000, "Bounded video duration");
                check(video.getInt("width") > 0 && video.getInt("width") <= 720 && video.getInt("height") > 0 && video.getInt("height") <= 720, "Bounded video dimensions");
                check(row.getString("sha256").matches("[0-9a-f]{64}"), "Actual replay bytes reached the fixture"); return;
            }
            SystemClock.sleep(150);
        }
        throw new AssertionError("Replay did not become ready: " + id);
    }
    private JSONObject replay(String id) throws Exception {
        JSONArray rows = state().getJSONArray("replays");
        for (int i = 0; i < rows.length(); i++) if (id.equals(rows.getJSONObject(i).getString("submissionId"))) return rows.getJSONObject(i);
        return null;
    }
    private JSONObject state() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL("http://127.0.0.1:8787/_test/submissions").openConnection();
        connection.setConnectTimeout(3000); connection.setReadTimeout(3000);
        try {
            check(connection.getResponseCode() == 200, "Separate test server reachable");
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192]; int count;
                while ((count = input.read(buffer)) != -1) { check(bytes.size() + count <= 1024 * 1024, "Fixture response exceeds 1 MiB"); bytes.write(buffer, 0, count); }
                return new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally { connection.disconnect(); }
    }

    private File[] localVideos() { File[] files = new File(getTargetContext().getCacheDir(), "relay-local-preview").listFiles((dir, name) -> name.endsWith(".mp4")); return files == null ? new File[0] : files; }
    private File localVideo() { File[] files = localVideos(); check(files.length == 1 && files[0].length() > 0, "Exactly one host-owned local MP4"); return files[0]; }
    private void verifyVideo(File file) throws Exception {
        MediaMetadataRetriever metadata = new MediaMetadataRetriever();
        try {
            metadata.setDataSource(file.getAbsolutePath());
            check("yes".equals(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO)), "MP4 has video");
            long duration = Long.parseLong(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)); check(duration > 0 && duration <= 10000, "Local MP4 duration");
            int width = Integer.parseInt(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            int height = Integer.parseInt(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            check(width > 0 && height > 0 && width <= 720 && height <= 720, "Local MP4 dimensions");
        } finally { metadata.release(); }
    }
    private void rotate() {
        Activity previous = activity(); main(() -> { previous.setRequestedOrientation(previous.getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE ? ActivityInfo.SCREEN_ORIENTATION_PORTRAIT : ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE); return null; });
        waitFor(() -> activity() != previous && main(() -> activity().hasWindowFocus()), "Activity recreation on rotation", 10000);
    }
    private VideoView video() { return (VideoView) views().stream().filter(view -> view instanceof VideoView).findFirst().orElseThrow(() -> new AssertionError("VideoView missing")); }
    private ArrayDeque<View> views() {
        ArrayDeque<View> all = new ArrayDeque<>(), queue = new ArrayDeque<>(); queue.add(activity().getWindow().getDecorView());
        while (!queue.isEmpty()) { View view = queue.remove(); all.add(view); if (view instanceof ViewGroup) for (int i = 0; i < ((ViewGroup) view).getChildCount(); i++) queue.add(((ViewGroup) view).getChildAt(i)); }
        return all;
    }
    private <T> T main(Supplier<T> read) {
        AtomicReference<T> result = new AtomicReference<>(); AtomicReference<Throwable> failure = new AtomicReference<>();
        runOnMainSync(() -> { try { result.set(read.get()); } catch (Throwable error) { failure.set(error); } });
        if (failure.get() != null) throw new AssertionError("Host UI inspection failed", failure.get()); return result.get();
    }
    private String waitText(String prefix, long timeout) {
        AtomicReference<String> text = new AtomicReference<>();
        waitFor(() -> { text.set(main(() -> views().stream().filter(view -> view instanceof TextView).map(view -> ((TextView) view).getText().toString()).filter(value -> value.startsWith(prefix)).findFirst().orElse(null))); return text.get() != null; }, "UI text: " + prefix, timeout);
        return text.get();
    }
    private JSONObject deliveryResult() throws Exception {
        String value = main(() -> views().stream().filter(view -> view instanceof TextView).map(view -> ((TextView) view).getText().toString()).filter(text -> text.startsWith("{\n") && text.contains("\"submissionId\"")).findFirst().orElseThrow(() -> new AssertionError("Delivery result missing")));
        return new JSONObject(value);
    }
    private String safeStatus() { try { return main(() -> views().stream().filter(view -> view instanceof TextView).map(view -> ((TextView) view).getText().toString()).filter(text -> text.startsWith("Sending ") || text.startsWith("delivery:") || text.startsWith("cancelled:") || text.startsWith("Ready for relay") || text.startsWith("No local video:")).reduce("", (a, b) -> a + "\n" + b)); } catch (Throwable error) { return "Could not inspect UI: " + error; } }
    private void waitFor(Supplier<Boolean> condition, String description, long timeout) { long deadline = SystemClock.uptimeMillis() + timeout; while (SystemClock.uptimeMillis() < deadline) { if (condition.get()) return; SystemClock.sleep(150); } throw new AssertionError("Timed out: " + description); }

    private void setText(String key, String value) { AccessibilityNodeInfo node = seek(key, true); try { Bundle args = new Bundle(); args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value); check(node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args), "Set " + key); } finally { node.recycle(); } }
    private void setSwitch(String key, boolean value) { AccessibilityNodeInfo node = seek(key); boolean checked = node.isChecked(); node.recycle(); if (checked != value) tap(key); }
    private void tap(String key) {
        AccessibilityNodeInfo node = seek(key);
        try { while (!node.isClickable()) { AccessibilityNodeInfo parent = node.getParent(); check(parent != null, "Clickable control: " + key); node.recycle(); node = parent; } check(node.isEnabled() && node.performAction(AccessibilityNodeInfo.ACTION_CLICK), "Tap " + key); }
        finally { node.recycle(); } SystemClock.sleep(100);
    }
    private AccessibilityNodeInfo seek(String key) { return seek(key, false); }
    private AccessibilityNodeInfo seek(String key, boolean editable) {
        long deadline = SystemClock.uptimeMillis() + 12000;
        do {
            AccessibilityNodeInfo node = find(key, editable); if (node != null) return node;
            for (int i = 0; i < 15 && scroll(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD); i++) { node = find(key, editable); if (node != null) return node; }
            for (int i = 0; i < 15; i++) { node = find(key, editable); if (node != null) return node; if (!scroll(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) break; }
            SystemClock.sleep(150);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new AssertionError("UI control not found: " + key);
    }
    private boolean scroll(int action) { AccessibilityNodeInfo node = find("android.widget.ScrollView"); if (node == null) return false; try { boolean changed = node.performAction(action); SystemClock.sleep(200); return changed; } finally { node.recycle(); } }
    private AccessibilityNodeInfo find(String key) { return find(key, false); }
    private AccessibilityNodeInfo find(String key, boolean editable) {
        AccessibilityNodeInfo root = automation.getRootInActiveWindow(); if (root == null) return null;
        ArrayDeque<AccessibilityNodeInfo> queue = new ArrayDeque<>(); queue.add(root); AccessibilityNodeInfo found = null; int visited = 0;
        while (!queue.isEmpty()) {
            AccessibilityNodeInfo node = queue.remove();
            if (found == null && node.isVisibleToUser() && (!editable || node.isEditable()) && (key.equalsIgnoreCase(String.valueOf(node.getText())) || key.equalsIgnoreCase(String.valueOf(node.getContentDescription())) || key.contentEquals(node.getClassName() == null ? "" : node.getClassName()))) found = node;
            else { if (found == null && ++visited <= 1000) for (int i = 0; i < node.getChildCount(); i++) { AccessibilityNodeInfo child = node.getChild(i); if (child != null) queue.add(child); } node.recycle(); }
        }
        return found;
    }
    private static String hex(byte[] bytes) { StringBuilder value = new StringBuilder(); for (byte b : bytes) value.append(String.format("%02x", b & 255)); return value.toString(); }
    private static void check(boolean condition, String message) { if (!condition) throw new AssertionError(message); }
    private void pass(String name) { passed++; Bundle status = new Bundle(); status.putString("stream", "\nPASS " + passed + ": " + name + "\n"); sendStatus(0, status); }
}
