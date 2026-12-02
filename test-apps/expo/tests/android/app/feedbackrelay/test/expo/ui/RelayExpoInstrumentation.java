package app.feedbackrelay.test.expo.ui;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Set;

/** Real test-app controls and fixture receipts; no hooks or code in the shipped SDK. */
public final class RelayExpoInstrumentation extends Instrumentation {
    private UiAutomation automation;
    private int passed;
    private boolean replayOnly;

    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        replayOnly = arguments != null && "replay".equals(arguments.getString("relayCase"));
        start();
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        result.putInt("relayProcessId", android.os.Process.myPid());
        Bundle started = new Bundle(); started.putInt("relayProcessId", android.os.Process.myPid()); sendStatus(0, started);
        try {
            automation = getUiAutomation();
            AccessibilityServiceInfo service = automation.getServiceInfo();
            service.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
            automation.setServiceInfo(service);
            Intent launch = new Intent(Intent.ACTION_VIEW, Uri.parse("relay-expo-test://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8081"));
            launch.setClassName("app.feedbackrelay.test.expo", "app.feedbackrelay.test.expo.MainActivity");
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
            getTargetContext().startActivity(launch);
            waitStatus("Ready", 45000);

            JSONObject row, body;
            if (!replayOnly) {
                row = send("test.send");
                body = row.getJSONObject("submission");
                check("data".equals(body.getString("kind")), "JSON submission kind");
                check("react-native".equals(body.getJSONObject("sdk").getString("platform")), "Published React Native SDK");
                check("Android".equals(body.getJSONObject("device").getString("osName")), "Android diagnostics");
                check(body.getJSONObject("device").getLong("memoryTotalBytes") > 0, "Memory diagnostics");
                JSONObject data = body.getJSONObject("data");
                check(data.getInt("count") == 0 && !data.getBoolean("consent"), "Exact falsy JSON values");
                check(data.getJSONArray("tags").toString().equals("[\"mobile\",\"test\"]"), "JSON arrays");
                check(body.getJSONObject("screenshot").getLong("byteSize") > 0, "Binary screenshot uploaded");
                pass("JSON, native diagnostics and binary screenshot");

                tap("diagnostic"); waitStatus("Ready", 10000);
                body = send("test.diagnostic").getJSONObject("submission");
                check("diagnostic".equals(body.getString("kind")), "Error normalization");
                check("error".equals(body.getJSONObject("data").getString("type")), "Error details");
                body = send("Send a circular diagnostic").getJSONObject("submission");
                check("#".equals(body.getJSONObject("data").getJSONObject("value").getJSONObject("self").getString("$ref")), "Circular reference marker");
                check(!body.toString().contains("synthetic-secret"), "Diagnostic redaction");
                pass("Errors and circular objects");

                tap("contact"); waitStatus("Ready", 10000);
                row = send("Send multipart text");
                check("multipart".equals(row.getString("encoding")), "Text FormData remains multipart");
                check(row.getJSONObject("submission").getJSONObject("data").getJSONArray("tag").toString().equals("[\"one\",\"two\"]"), "Repeated multipart fields");
                assertFiles(send("test.files"));
                pass("Multipart fields and exact caller file bytes");

                setSwitch("test.screenshot", true);
                check(!send("test.send").getJSONObject("submission").has("screenshot"), "Per-send capture restriction");
                setSwitch("test.screenshot", false);
                tap("Reject oversized data"); waitStatus("Error [invalid-data]", 10000);
                tap("Reject reserved form field"); waitStatus("Error [invalid-data]", 10000);
                tap("Reject unreadable file"); waitStatus("Error [invalid-data]", 10000);
                pass("Screenshot restriction and local rejection");

                tap("fail-once"); waitStatus("Ready", 10000);
                tap("test.send"); String failed = waitStatus("Error [delivery]", 20000);
                String retryId = failed.substring(failed.lastIndexOf("Submission: ") + "Submission: ".length()).trim();
                check(retryId.equals(send("test.retry").getJSONObject("submission").getString("submissionId")), "Explicit retry keeps ID");
                tap("contact"); waitStatus("Ready", 10000);
                pass("Delivery failure and deliberate same-ID retry");
            }
            if (replayOnly) check(send("test.send").getJSONObject("submission").has("screenshot"), "Warm the native upload connection");

            tap("upload-disconnect-once"); waitStatus("Ready", 10000);
            setSwitch("test.replay", true); tap("Apply connection"); waitStatus("Ready", 10000);
            SystemClock.sleep(2600);
            tap("test.previewReplay");
            boolean previewAvailable = waitText("test.previewStatus", "local only", "Video unavailable:", 30000).contains("local only");
            body = send("test.send").getJSONObject("submission");
            check(!body.has("screenshot"), "Replay replaces PNG");
            assertReplay(body.getString("submissionId"), previewAvailable);
            // Replacing a visible local preview must not reuse a released video player.
            row = send("test.files"); assertFiles(row); assertReplay(row.getJSONObject("submission").getString("submissionId"), previewAvailable);
            tap("test.clearReplay"); waitStatus("Replay history cleared", 10000);
            tap("test.destroyReplay"); waitStatus("Recorder destroyed", 10000);
            body = send("test.send").getJSONObject("submission");
            check(!body.has("screenshot"), "Destroyed recorder does not enable PNG");
            check(replay(body.getString("submissionId")) == null, "Destroyed recorder creates no new replay work");
            Set<String> beforePeers = new HashSet<>();
            JSONArray previousPeers = state().getJSONArray("submissions");
            for (int i = 0; i < previousPeers.length(); i++) beforePeers.add(previousPeers.getJSONObject(i).getJSONObject("submission").getString("submissionId"));
            tap("Send to two relays"); waitStatus("Accepted:", 20000);
            JSONArray peerRows = state().getJSONArray("submissions"); int peerCount = 0;
            for (int i = 0; i < peerRows.length(); i++) {
                JSONObject peerBody = peerRows.getJSONObject(i).getJSONObject("submission");
                String id = peerBody.getString("submissionId");
                if (!beforePeers.contains(id)) {
                    peerCount++; check(!peerBody.has("screenshot") && replay(id) == null, "New peer sends remain media-free after recorder destruction");
                }
            }
            check(peerCount == 2, "Both relay submissions remain accepted after recorder destruction");
            pass("Local replay preview, repeated sends, attachment, clear and destroy");

            setSwitch("test.replay", false); tap("Apply connection"); waitStatus("Ready", 10000);
            check(send("test.send").getJSONObject("submission").has("screenshot"), "PNG restored after replay opt-out");
            tap("wait"); waitStatus("Ready", 10000);
            tap("test.send"); waitStatus("Sending to wait", 10000);
            tap("test.cancel"); waitStatus("Error [cancelled]", 20000);
            tap("test.destroy"); waitStatus("Destroyed.", 10000);
            pass("Replay opt-out, cancellation and client destruction");
            result.putInt("relayTestsPassed", passed);
            finish(Activity.RESULT_OK, result);
        } catch (Throwable error) {
            result.putString("stream", "\nFAIL after " + passed + " cases: " + error + "\n");
            result.putString("relayFailure", android.util.Log.getStackTraceString(error));
            result.putString("relayWindow", windowSummary());
            finish(Activity.RESULT_CANCELED, result);
        }
    }

    private void assertFiles(JSONObject row) throws Exception {
        check("multipart".equals(row.getString("encoding")), "File FormData remains multipart");
        JSONArray files = row.getJSONObject("submission").getJSONArray("attachments");
        check(files.length() == 2, "Both attachments arrived");
        check("notes.txt".equals(files.getJSONObject(0).getString("name")) && files.getJSONObject(0).getLong("byteSize") == 19, "Text file name and length");
        check("pixel 雪.png".equals(files.getJSONObject(1).getString("name")) && files.getJSONObject(1).getLong("byteSize") == 70, "Unicode image name and length");
        check("de6e0602df8cff60fd70efb148b35384f912486c88aeb7a6a91bd1ac39f45c25".equals(files.getJSONObject(0).getString("sha256")), "Exact text file bytes");
        check("abc58d5127d7cdf313beb9ec8ee839860a9c6bfbc48c8b8eb6a3f7d8bb63de6f".equals(files.getJSONObject(1).getString("sha256")), "Exact image file bytes");
    }

    private void assertReplay(String id, boolean requireVideo) throws Exception {
        long deadline = SystemClock.uptimeMillis() + 30000;
        while (SystemClock.uptimeMillis() < deadline) {
            JSONObject row = replay(id);
            if (row != null && !"pending".equals(row.getString("status"))) {
                check(!requireVideo || "ready".equals(row.getString("status")), "A working preview encoder must deliver video: " + row);
                if ("ready".equals(row.getString("status"))) {
                    JSONObject video = row.getJSONObject("video");
                    check("video/mp4".equals(video.getString("mimeType")), "MP4 descriptor");
                    check(video.getDouble("durationMs") > 0 && video.getDouble("durationMs") <= 10000, "Bounded replay duration");
                    check(video.getInt("width") > 0 && video.getInt("width") <= 720 && video.getInt("height") > 0 && video.getInt("height") <= 720, "Bounded replay dimensions");
                    check(row.getString("sha256").matches("[0-9a-f]{64}"), "Video bytes reached test server");
                    JSONArray requests = state().getJSONArray("requests");
                    int disconnected = 0, accepted = 0;
                    String path = "/_test/uploads/" + row.getString("id");
                    for (int i = 0; i < requests.length(); i++) {
                        JSONObject request = requests.getJSONObject(i);
                        if (path.equals(request.optString("path"))) {
                            if ("disconnected".equals(request.optString("status"))) {
                                check(request.optBoolean("expectContinue"), "Handshake precedes Android file streaming"); disconnected++;
                            }
                            else if (request.optInt("status") == 204) accepted++;
                        }
                    }
                    check(disconnected == 1 && accepted == 1, "One dropped handshake and one complete binary upload");
                } else check("omitted".equals(row.getString("status")) && !row.optString("reason").isEmpty(), "Explicit replay omission");
                return;
            }
            SystemClock.sleep(200);
        }
        throw new AssertionError("Replay did not reach ready or omitted within 30 seconds: " + id);
    }

    private JSONObject replay(String id) throws Exception {
        JSONArray rows = state().getJSONArray("replays");
        for (int i = 0; i < rows.length(); i++) if (id.equals(rows.getJSONObject(i).getString("submissionId"))) return rows.getJSONObject(i);
        return null;
    }

    private JSONObject send(String control) throws Exception {
        Set<String> before = new HashSet<>();
        JSONArray previous = state().getJSONArray("submissions");
        for (int i = 0; i < previous.length(); i++) before.add(previous.getJSONObject(i).getJSONObject("submission").getString("submissionId"));
        tap(control);
        long deadline = SystemClock.uptimeMillis() + 25000;
        while (SystemClock.uptimeMillis() < deadline) {
            JSONArray rows = state().getJSONArray("submissions");
            for (int i = rows.length() - 1; i >= 0; i--) {
                JSONObject row = rows.getJSONObject(i), body = row.getJSONObject("submission");
                String id = body.getString("submissionId");
                if (!before.contains(id) && body.optJSONObject("sdk") != null && "react-native".equals(body.getJSONObject("sdk").optString("platform")) && "Android".equals(body.getJSONObject("device").optString("osName"))) {
                    waitStatus("Accepted: " + id, 10000);
                    check("0.1.2".equals(body.getJSONObject("sdk").getString("version")), "Selected SDK version reached the server");
                    check("app.feedbackrelay.test.expo".equals(body.getJSONObject("app").getString("id")), "Native app identity was inferred");
                    return row;
                }
            }
            SystemClock.sleep(200);
        }
        throw new AssertionError("No accepted Android submission after " + control + "; status: " + text("test.status"));
    }

    private JSONObject state() throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL("http://127.0.0.1:8787/_test/submissions").openConnection();
        connection.setConnectTimeout(3000); connection.setReadTimeout(3000);
        try {
            check(connection.getResponseCode() == 200, "Separate test server is reachable");
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192]; int count;
                while ((count = input.read(buffer)) != -1) {
                    check(bytes.size() + count <= 1024 * 1024, "Fixture response exceeds 1 MiB; restart the separate test server");
                    bytes.write(buffer, 0, count);
                }
                return new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally { connection.disconnect(); }
    }

    private void tap(String key) {
        AccessibilityNodeInfo node = seek(key);
        try {
            while (!node.isClickable()) {
                AccessibilityNodeInfo parent = node.getParent();
                check(parent != null, "No clickable ancestor for " + key);
                node.recycle(); node = parent;
            }
            check(node.isEnabled() && node.performAction(AccessibilityNodeInfo.ACTION_CLICK), "Cannot tap " + key);
        } finally { node.recycle(); }
        SystemClock.sleep(150);
    }

    private void setSwitch(String key, boolean value) {
        AccessibilityNodeInfo node = seek(key); boolean checked = node.isChecked(); node.recycle();
        if (checked != value) tap(key);
    }

    private String waitStatus(String expected, long timeout) { return waitText("test.status", expected, null, timeout); }
    private String waitText(String key, String expected, String alternative, long timeout) {
        long deadline = SystemClock.uptimeMillis() + timeout; String last = "";
        while (SystemClock.uptimeMillis() < deadline) {
            AccessibilityNodeInfo node = find(key);
            if (node == null) {
                try { node = seek(key); } catch (AssertionError notReady) { SystemClock.sleep(150); continue; }
            }
            if (node != null) {
                last = String.valueOf(node.getText()); node.recycle();
                if (last.contains(expected) || alternative != null && last.contains(alternative)) return last;
            }
            SystemClock.sleep(150);
        }
        throw new AssertionError("Expected " + key + " to contain " + expected + "; got: " + last + ". Start Metro and open the Expo development build first.");
    }

    private String text(String key) {
        AccessibilityNodeInfo node = find(key);
        if (node == null) return "unavailable";
        try { return String.valueOf(node.getText()); } finally { node.recycle(); }
    }

    private AccessibilityNodeInfo seek(String key) {
        AccessibilityNodeInfo node = find(key);
        if (node != null) return node;
        for (int i = 0; i < 15 && scroll(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD); i++) {}
        for (int i = 0; i < 15; i++) {
            node = find(key); if (node != null) return node;
            if (!scroll(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) break;
        }
        throw new AssertionError("Control not found: " + key);
    }

    private boolean scroll(int action) {
        AccessibilityNodeInfo node = find("test.scroll");
        if (node == null) return false;
        try { boolean changed = node.performAction(action); SystemClock.sleep(120); return changed; }
        finally { node.recycle(); }
    }

    private AccessibilityNodeInfo find(String key) {
        AccessibilityNodeInfo root = automation.getRootInActiveWindow();
        if (root == null) return null;
        ArrayDeque<AccessibilityNodeInfo> queue = new ArrayDeque<>(); queue.add(root);
        AccessibilityNodeInfo match = null; int visited = 0;
        while (!queue.isEmpty()) {
            AccessibilityNodeInfo node = queue.remove();
            String id = node.getViewIdResourceName();
            if (match == null && node.isVisibleToUser() && (key.equals(id) || id != null && id.endsWith(":id/" + key) || key.contentEquals(node.getContentDescription() == null ? "" : node.getContentDescription()) || key.contentEquals(node.getText() == null ? "" : node.getText()))) match = node;
            else {
                if (match == null && ++visited <= 3000) for (int i = 0; i < node.getChildCount(); i++) { AccessibilityNodeInfo child = node.getChild(i); if (child != null) queue.add(child); }
                node.recycle();
            }
        }
        return match;
    }

    private String windowSummary() {
        if (automation == null) return "UI automation was not initialized.";
        ArrayDeque<AccessibilityNodeInfo> queue = new ArrayDeque<>();
        StringBuilder summary = new StringBuilder(); int visited = 0;
        try {
            AccessibilityNodeInfo root = automation.getRootInActiveWindow();
            if (root == null) return "No active window.";
            queue.add(root);
            while (!queue.isEmpty() && visited++ < 60) {
                AccessibilityNodeInfo node = queue.remove();
                try {
                    String text = String.valueOf(node.getText());
                    summary.append(node.getViewIdResourceName()).append(' ').append(node.getContentDescription()).append(' ')
                        .append(text.substring(0, Math.min(text.length(), 160))).append('\n');
                    for (int i = 0; i < node.getChildCount(); i++) { AccessibilityNodeInfo child = node.getChild(i); if (child != null) queue.add(child); }
                } finally { node.recycle(); }
            }
        } catch (Throwable error) { summary.append("Window inspection failed: ").append(error); }
        finally { while (!queue.isEmpty()) queue.remove().recycle(); }
        return summary.toString();
    }

    private static void check(boolean condition, String message) { if (!condition) throw new AssertionError(message); }
    private void pass(String name) { passed++; Bundle status = new Bundle(); status.putString("stream", "\nPASS " + passed + ": " + name + "\n"); sendStatus(0, status); }
}
