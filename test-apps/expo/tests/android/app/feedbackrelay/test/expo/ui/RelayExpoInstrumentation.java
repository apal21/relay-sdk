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
import java.io.File;
import java.io.FileInputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Set;

/** Real test-app controls and fixture receipts; no hooks or code in the shipped SDK. */
public final class RelayExpoInstrumentation extends Instrumentation {
    private UiAutomation automation;
    private int passed;
    private boolean replayOnly;
    private boolean transportOnly;
    private String expectedSdkVersion = "0.1.3";

    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        replayOnly = arguments != null && "replay".equals(arguments.getString("relayCase"));
        transportOnly = arguments != null && "transport".equals(arguments.getString("relayCase"));
        if (arguments != null) expectedSdkVersion = arguments.getString("expectedSdkVersion", expectedSdkVersion);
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

            if (transportOnly) {
                runTransport(); result.putInt("relayTestsPassed", passed); finish(Activity.RESULT_OK, result); return;
            }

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
            android.util.Log.e("RelayExpoTest", "UI checks failed after " + passed + " groups", error);
            result.putString("stream", "\nFAIL after " + passed + " cases: " + error + "\n");
            result.putString("relayFailure", android.util.Log.getStackTraceString(error));
            sendStatus(-2, result);
            finish(Activity.RESULT_CANCELED, result);
        }
    }

    private void runTransport() throws Exception {
        check("http://127.0.0.1:8788".equals(state().getString("storageOrigin")), "A separate loopback storage origin is required");
        Set<String> oldFiles = sdkFiles();
        selectRelay("upload-no-continue");
        int start = state().getJSONArray("requests").length();
        JSONObject row = send("test.send");
        check(row.getJSONObject("submission").getJSONObject("screenshot").getLong("byteSize") > 0, "PNG capture reached separate storage");
        assertFiles(send("test.files")); assertFiles(send("test.files")); assertHostFiles();
        JSONArray requests = state().getJSONArray("requests");
        check(requests.length() - start == 9, "Three sends each use one ticket, one PNG upload and one event request");
        check(assertTransportRequests(start) == 3, "Three binary PNG uploads completed without Expect");
        pass("Separate storage, no 100 Continue, PNG and repeated native URI multipart bytes");

        selectRelay("upload-disconnect-once");
        start = state().getJSONArray("requests").length();
        assertFiles(send("test.files")); assertHostFiles();
        requests = state().getJSONArray("requests");
        int beforeBody = 0;
        for (int i = start; i < requests.length(); i++) {
            JSONObject request = requests.getJSONObject(i);
            if ("disconnected".equals(request.optString("status"))) { beforeBody++; check(request.optInt("bodyByteSize", -1) == 0, "Stale connection drops before body consumption"); }
        }
        check(beforeBody == 1, "A reused storage connection was dropped exactly once");
        assertTransportRequests(start);
        selectRelay("upload-disconnect-after-body-once");
        start = state().getJSONArray("requests").length();
        row = send("test.files"); assertFiles(row); assertHostFiles();
        requests = state().getJSONArray("requests"); int afterBody = 0;
        for (int i = start; i < requests.length(); i++) {
            JSONObject request = requests.getJSONObject(i);
            if ("disconnected-after-body".equals(request.optString("status"))) {
                afterBody++; check(request.getLong("byteSize") > 0 && request.getString("sha256").matches("[0-9a-f]{64}"), "Complete PNG bytes were consumed before disconnection");
            }
        }
        check(afterBody == 1, "One intentional after-body disconnect"); assertTransportRequests(start);
        selectRelay("fail-once");
        tap("test.send"); String failed = waitStatus("Error [delivery]", 20000);
        String id = failed.substring(failed.lastIndexOf("Submission: ") + "Submission: ".length()).trim();
        check(id.equals(send("test.retry").getJSONObject("submission").getString("submissionId")), "Explicit retry retains the original submission ID");
        check(submissionCount(id) == 1, "Retry does not create a duplicate accepted submission");
        selectRelay("wait"); setSwitch("test.screenshot", true);
        tap("test.send"); waitStatus("Sending to wait", 10000); tap("test.cancel");
        String cancelled = waitStatus("Error [cancelled]", 20000);
        String cancelledId = cancelled.substring(cancelled.lastIndexOf("Submission: ") + "Submission: ".length()).trim();
        check(submissionCount(cancelledId) == 0, "Cancelled request is not accepted"); setSwitch("test.screenshot", false);
        pass("Stale connections before and after body, same-ID retry and cancellation");

        selectRelay("upload-no-continue"); setSwitch("test.replay", true); tap("Apply connection"); waitStatus("Ready", 10000);
        SystemClock.sleep(2600); tap("test.previewReplay");
        boolean available = waitText("test.previewStatus", "local only", "Video unavailable:", 30000).contains("local only");
        start = state().getJSONArray("requests").length();
        row = send("test.send"); JSONObject body = row.getJSONObject("submission");
        check(!body.has("screenshot"), "Replay never falls back to a PNG"); assertReplay(body.getString("submissionId"), available, 0);
        row = send("test.files"); assertFiles(row); assertHostFiles();
        assertReplay(row.getJSONObject("submission").getString("submissionId"), available, 0); assertTransportRequests(start);
        if (available) {
            selectRelay("replay-upload-fail"); SystemClock.sleep(2600);
            row = send("test.send"); body = row.getJSONObject("submission"); id = body.getString("submissionId");
            check(!body.has("screenshot"), "Video failure cannot add a screenshot fallback");
            long deadline = SystemClock.uptimeMillis() + 30000; boolean failedUpload = false;
            while (SystemClock.uptimeMillis() < deadline && !failedUpload) {
                JSONObject replay = replay(id);
                if (replay != null) {
                    String path = "/_test/uploads/" + replay.getString("id"); requests = state().getJSONArray("requests");
                    for (int i = 0; i < requests.length(); i++) if (path.equals(requests.getJSONObject(i).optString("path")) && requests.getJSONObject(i).optInt("status") == 503) failedUpload = true;
                }
                if (!failedUpload) SystemClock.sleep(200);
            }
            check(failedUpload && submissionCount(id) == 1, "Main receipt remains accepted when replay upload fails");
        }
        tap("test.clearReplay"); waitStatus("Replay history cleared", 10000); tap("test.destroyReplay"); waitStatus("Recorder destroyed", 10000);
        tap("test.destroy"); waitStatus("Destroyed.", 10000);
        long deadline = SystemClock.uptimeMillis() + 5000;
        Set<String> remaining;
        do { remaining = sdkFiles(); remaining.removeAll(oldFiles); if (remaining.isEmpty()) break; SystemClock.sleep(100); } while (SystemClock.uptimeMillis() < deadline);
        check(remaining.isEmpty(), "New SDK-owned PNG/MP4 files are released after clear and destroy: " + remaining); assertHostFiles();
        pass("Repeated MP4 uploads, accepted receipt on video failure and owned-file cleanup");
    }

    private int assertTransportRequests(int start) throws Exception {
        JSONArray requests = state().getJSONArray("requests"); int uploads = 0;
        for (int i = start; i < requests.length(); i++) {
            JSONObject request = requests.getJSONObject(i);
            check(!request.optBoolean("expectContinue"), "No Android transport request adds Expect");
            if (request.getString("path").startsWith("/_test/uploads/")) {
                check("127.0.0.1:8788".equals(request.getString("host")) && !request.getBoolean("hasRelayKey"), "Storage has its own origin and never receives the relay key");
                if (request.optInt("status") == 204) {
                    uploads++; check(request.getLong("byteSize") > 0 && request.getLong("bodyByteSize") > request.getLong("byteSize") && request.getString("sha256").matches("[0-9a-f]{64}"), "Binary media bytes were received and hashed");
                }
            }
        }
        return uploads;
    }

    private int submissionCount(String id) throws Exception {
        JSONArray rows = state().getJSONArray("submissions"); int found = 0;
        for (int i = 0; i < rows.length(); i++) if (id.equals(rows.getJSONObject(i).getJSONObject("submission").getString("submissionId"))) found++;
        return found;
    }

    private void assertHostFiles() throws Exception {
        check(fileHash(new File(getTargetContext().getCacheDir(), "relay-host-fixture.txt")).equals("de6e0602df8cff60fd70efb148b35384f912486c88aeb7a6a91bd1ac39f45c25"), "Caller-owned text remains unchanged");
        check(fileHash(new File(getTargetContext().getCacheDir(), "relay-host-fixture.png")).equals("abc58d5127d7cdf313beb9ec8ee839860a9c6bfbc48c8b8eb6a3f7d8bb63de6f"), "Caller-owned PNG remains unchanged");
    }

    private String fileHash(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = new FileInputStream(file)) { byte[] buffer = new byte[4096]; int count; while ((count = input.read(buffer)) != -1) digest.update(buffer, 0, count); }
        StringBuilder hex = new StringBuilder(); for (byte value : digest.digest()) hex.append(String.format("%02x", value & 0xff)); return hex.toString();
    }

    private Set<String> sdkFiles() {
        Set<String> result = new HashSet<>(); File[] folders = getTargetContext().getCacheDir().listFiles();
        if (folders != null) for (File folder : folders) if (folder.getName().startsWith("relay-rn-") || folder.getName().equals("relay-replay")) {
            File[] files = folder.listFiles(); if (files != null) for (File file : files) if (file.isFile() && (file.getName().endsWith(".png") || file.getName().endsWith(".mp4"))) result.add(file.getAbsolutePath());
        }
        return result;
    }

    private void selectRelay(String id) {
        AccessibilityNodeInfo node = seek("test.relay");
        try { Bundle value = new Bundle(); value.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, id); check(node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, value), "Cannot select relay " + id); }
        finally { node.recycle(); }
        SystemClock.sleep(300); waitStatus("Ready", 10000);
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
        assertReplay(id, requireVideo, 1);
    }

    private void assertReplay(String id, boolean requireVideo, int expectedDisconnects) throws Exception {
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
                                check(!request.optBoolean("expectContinue"), "Android upload does not require a 100 Continue handshake"); disconnected++;
                            }
                            else if (request.optInt("status") == 204) accepted++;
                        }
                    }
                    check(disconnected == expectedDisconnects && accepted == 1, "Expected connection faults and one complete binary upload");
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
                    check(expectedSdkVersion.equals(body.getJSONObject("sdk").getString("version")), "Selected SDK version reached the server");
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
            AccessibilityNodeInfo node = find(key, deadline);
            if (node == null) {
                try { node = seek(key, deadline); } catch (AssertionError notReady) { SystemClock.sleep(150); continue; }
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
        return seek(key, SystemClock.uptimeMillis() + 10000);
    }

    private AccessibilityNodeInfo seek(String key, long deadline) {
        AccessibilityNodeInfo node = find(key, deadline);
        if (node != null) return node;
        for (int i = 0; i < 15 && SystemClock.uptimeMillis() < deadline && scroll(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD, deadline); i++) {}
        for (int i = 0; i < 15 && SystemClock.uptimeMillis() < deadline; i++) {
            node = find(key, deadline); if (node != null) return node;
            if (!scroll(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD, deadline)) break;
        }
        throw new AssertionError("Control not found: " + key);
    }

    private boolean scroll(int action, long deadline) {
        AccessibilityNodeInfo node = find("test.scroll", deadline);
        if (node == null) return false;
        try { boolean changed = node.performAction(action); SystemClock.sleep(120); return changed; }
        finally { node.recycle(); }
    }

    private AccessibilityNodeInfo find(String key) {
        return find(key, SystemClock.uptimeMillis() + 10000);
    }

    private AccessibilityNodeInfo find(String key, long deadline) {
        if (SystemClock.uptimeMillis() >= deadline) return null;
        AccessibilityNodeInfo root = automation.getRootInActiveWindow();
        if (root == null) return null;
        ArrayDeque<AccessibilityNodeInfo> queue = new ArrayDeque<>(); queue.add(root);
        AccessibilityNodeInfo match = null; int visited = 0;
        while (!queue.isEmpty() && SystemClock.uptimeMillis() < deadline) {
            AccessibilityNodeInfo node = queue.remove();
            String id = node.getViewIdResourceName();
            if (match == null && node.isVisibleToUser() && (key.equals(id) || id != null && id.endsWith(":id/" + key) || key.contentEquals(node.getContentDescription() == null ? "" : node.getContentDescription()) || key.contentEquals(node.getText() == null ? "" : node.getText()))) match = node;
            else {
                if (match == null && ++visited <= 3000) for (int i = 0; i < node.getChildCount() && SystemClock.uptimeMillis() < deadline; i++) { AccessibilityNodeInfo child = node.getChild(i); if (child != null) queue.add(child); }
                node.recycle();
            }
        }
        while (!queue.isEmpty()) queue.remove().recycle();
        return match;
    }

    private static void check(boolean condition, String message) { if (!condition) throw new AssertionError(message); }
    private void pass(String name) { passed++; Bundle status = new Bundle(); status.putString("stream", "\nPASS " + passed + ": " + name + "\n"); sendStatus(0, status); }
}
