import XCTest

final class RelayExpoUITests: XCTestCase {
    private let expectedSDKVersion = "__RELAY_SDK_VERSION__" // Filled by the test runner.
    private var app: XCUIApplication!
    private var status: XCUIElement { app.staticTexts["test.status"] }
    override func setUpWithError() throws {
        continueAfterFailure = false
        app = XCUIApplication(bundleIdentifier: "app.feedbackrelay.test.expo")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let relayAlert = springboard.alerts.containing(NSPredicate(format: "label CONTAINS %@", "Relay Expo Test")).firstMatch
        if relayAlert.exists { relayAlert.buttons["Open"].tap() }
        else { app.launch() }
        XCTAssertTrue(status.waitForExistence(timeout: 30), app.debugDescription)
        wait("Ready", timeout: 30)
    }
    override func tearDownWithError() throws { app.terminate() }
    private func tap(_ element: XCUIElement) {
        for _ in 0..<12 {
            if element.exists && element.isHittable { break }
            if element.exists && element.frame.minY < app.frame.minY + 80 { app.swipeDown() } else { app.swipeUp() }
        }
        XCTAssertTrue(element.isHittable, app.debugDescription); element.tap()
    }
    private func wait(_ text: String, timeout: TimeInterval = 20) {
        let condition = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", text), object: status)
        XCTAssertEqual(XCTWaiter.wait(for: [condition], timeout: timeout), .completed, status.label)
    }
    private func enableReplay() {
        let toggle = app.switches["test.replay"]
        if toggle.value as? String != "1" { tap(toggle) }
        let enabled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "1"), object: toggle)
        XCTAssertEqual(XCTWaiter.wait(for: [enabled], timeout: 5), .completed, toggle.debugDescription)
        tap(app.buttons["Apply connection"])
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: app.buttons["test.previewReplay"])
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed, status.label)
        wait("Ready")
    }
    private func relay(_ id: String) { tap(app.buttons[id]) }
    private func accepted(_ submissionId: String? = nil) throws -> [String: Any] {
        wait("Accepted:")
        let id: String
        if let submissionId { id = submissionId }
        else { id = try XCTUnwrap(status.label.split(separator: " ").last.map(String.init)) }
        let done = expectation(description: "Read accepted submission")
        var payload: [String: Any]?; var failure: Error?
        URLSession.shared.dataTask(with: URL(string: "http://127.0.0.1:8787/_test/submissions")!) { data, _, error in
            defer { done.fulfill() }; failure = error
            guard let data, let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let submissions = value["submissions"] as? [[String: Any]] else { return }
            payload = submissions.compactMap { $0["submission"] as? [String: Any] }.last { $0["submissionId"] as? String == id }
        }.resume()
        wait(for: [done], timeout: 5); XCTAssertNil(failure)
        XCTAssertEqual((payload?["sdk"] as? [String: Any])?["version"] as? String, expectedSDKVersion)
        XCTAssertEqual((payload?["app"] as? [String: Any])?["id"] as? String, "app.feedbackrelay.test.expo")
        return try XCTUnwrap(payload)
    }
    func testCustomDataAndBinaryScreenshotHaveNoSDKUI() throws {
        tap(app.buttons["test.send"]); let body = try accepted()
        XCTAssertEqual(body["kind"] as? String, "data")
        let data = try XCTUnwrap(body["data"] as? [String: Any])
        XCTAssertEqual(data["message"] as? String, "A message from my own form")
        XCTAssertEqual(data["count"] as? Int, 0); XCTAssertEqual(data["consent"] as? Bool, false)
        XCTAssertEqual(data["tags"] as? [String], ["mobile", "test"])
        XCTAssertNotNil(body["screenshot"]); XCTAssertNotNil((body["device"] as? [String: Any])?["memoryTotalBytes"])
        XCTAssertEqual((body["sdk"] as? [String: Any])?["platform"] as? String, "react-native")
        XCTAssertFalse(app.buttons["relay.close"].exists)
    }
    func testErrorsAndCircularObjectsUseDiagnosticEnvelope() throws {
        relay("diagnostic"); tap(app.buttons["test.diagnostic"])
        var body = try accepted(); XCTAssertEqual(body["kind"] as? String, "diagnostic")
        XCTAssertEqual((body["data"] as? [String: Any])?["type"] as? String, "error")
        tap(app.buttons["Send a circular diagnostic"]); body = try accepted()
        let value = try XCTUnwrap((body["data"] as? [String: Any])?["value"] as? [String: Any])
        XCTAssertEqual((value["self"] as? [String: Any])?["$ref"] as? String, "#")
        XCTAssertFalse(String(describing: body).contains("synthetic-secret"))
    }
    func testPerSendScreenshotProhibition() throws {
        tap(app.switches["test.screenshot"]); tap(app.buttons["test.send"])
        XCTAssertNil(try accepted()["screenshot"])
    }
    func testInvalidDataFailsLocally() {
        tap(app.buttons["Reject oversized data"]); wait("Error [invalid-data]")
    }
    func testMultipartTextAndCallerFilesRemainMultipart() throws {
        tap(app.buttons["Send multipart text"])
        var body = try accepted(); var data = try XCTUnwrap(body["data"] as? [String: Any])
        XCTAssertEqual(body["kind"] as? String, "data"); XCTAssertEqual(data["tag"] as? [String], ["one", "two"])
        tap(app.buttons["test.files"])
        body = try accepted(); data = try XCTUnwrap(body["data"] as? [String: Any])
        XCTAssertEqual(data["message"] as? String, "A message from my own form")
        XCTAssertEqual(data["tag"] as? [String], ["one", "two"])
        let files = try XCTUnwrap(body["attachments"] as? [[String: Any]])
        XCTAssertEqual(files.count, 2); XCTAssertEqual(files.map { $0["field"] as? String }, ["document", "photo"])
        XCTAssertEqual(files.map { $0["name"] as? String }, ["notes.txt", "pixel 雪.png"])
        XCTAssertEqual(files.map { $0["mimeType"] as? String }, ["text/plain", "image/png"])
        XCTAssertEqual(files.map { $0["byteSize"] as? Int }, [19, 70])
        XCTAssertEqual(files.map { $0["sha256"] as? String }, [
            "de6e0602df8cff60fd70efb148b35384f912486c88aeb7a6a91bd1ac39f45c25",
            "abc58d5127d7cdf313beb9ec8ee839860a9c6bfbc48c8b8eb6a3f7d8bb63de6f",
        ])
        XCTAssertNotNil(body["screenshot"])
        tap(app.buttons["Reject unreadable file"]); wait("Error [invalid-data]")
        tap(app.buttons["Reject reserved form field"]); wait("Error [invalid-data]")
    }
    func testUriObjectRemainsOrdinaryJson() throws {
        tap(app.buttons["Send an object with a URI"])
        let body = try accepted(); let data = try XCTUnwrap(body["data"] as? [String: Any])
        XCTAssertEqual(body["kind"] as? String, "data"); XCTAssertNil(body["attachments"])
        XCTAssertEqual(data["uri"] as? String, "file:///not-an-attachment")
        XCTAssertEqual(data["password"] as? String, "explicit form data")
    }
    func testFailureAndExplicitRetryKeepSubmissionID() throws {
        relay("fail-once"); tap(app.buttons["test.send"]); wait("Error [delivery]")
        let id = try XCTUnwrap(status.label.components(separatedBy: "Submission: ").last)
        tap(app.buttons["test.retry"]); XCTAssertEqual(try accepted()["submissionId"] as? String, id)
    }
    func testChangingRelayCreatesANewClientAndClearsItsOldRetry() throws {
        relay("fail-once"); tap(app.buttons["test.send"]); wait("Error [delivery]")
        XCTAssertTrue(app.buttons["test.retry"].isEnabled)
        relay("contact"); wait("Ready")
        XCTAssertFalse(app.buttons["test.retry"].isEnabled)
        tap(app.buttons["test.send"]); XCTAssertEqual(try accepted()["kind"] as? String, "data")
    }
    func testUploadFailureCanRetryWithoutScreenshot() throws {
        relay("upload-fail"); tap(app.buttons["test.send"]); wait("Error [delivery]")
        let id = try XCTUnwrap(status.label.components(separatedBy: "Submission: ").last)
        tap(app.switches["test.screenshot"]); tap(app.buttons["test.retry"])
        let body = try accepted(); XCTAssertEqual(body["submissionId"] as? String, id); XCTAssertNil(body["screenshot"])
    }
    func testCancellationAndDestroyKeepAppControlsAvailable() {
        relay("wait"); tap(app.buttons["test.send"]); wait("Sending to wait")
        tap(app.buttons["test.cancel"]); wait("Error [cancelled]")
        tap(app.buttons["test.destroy"]); wait("Destroyed.")
    }
    func testReplayOptInClearAndDestroyKeepEventDeliveryUsable() throws {
        enableReplay()
        Thread.sleep(forTimeInterval: 2.1)
        tap(app.buttons["test.previewReplay"]); waitForPreview()
        tap(app.buttons["test.send"]); let first = try accepted(); XCTAssertNil(first["screenshot"])
        waitForPreview()
        let video = try XCTUnwrap(replayState(try XCTUnwrap(first["submissionId"] as? String)))
        XCTAssertTrue(["ready", "omitted"].contains(video["status"] as? String ?? ""))
        if video["status"] as? String == "ready" {
            let descriptor = try XCTUnwrap(video["video"] as? [String: Any]); XCTAssertEqual(descriptor["mimeType"] as? String, "video/mp4")
            XCTAssertLessThanOrEqual(descriptor["durationMs"] as? Double ?? .infinity, 10_000)
            XCTAssertEqual((video["sha256"] as? String)?.count, 64)
        } else { XCTAssertFalse((video["reason"] as? String ?? "").isEmpty) }
        tap(app.buttons["test.clearPreview"])
        let cleared = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "No local video preview yet."),
            object: app.staticTexts["test.previewStatus"])
        XCTAssertEqual(XCTWaiter.wait(for: [cleared], timeout: 10), .completed)
        tap(app.buttons["test.clearReplay"]); wait("Replay history cleared")
        tap(app.buttons["test.destroyReplay"]); wait("Recorder destroyed")
        tap(app.buttons["test.send"]); let second = try accepted(); XCTAssertNil(second["screenshot"])
        XCTAssertNil(try replayState(try XCTUnwrap(second["submissionId"] as? String), waitForRecord: false))
        tap(app.buttons["Send to two relays"]); wait("Accepted:")
        let receipts = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(app.staticTexts["test.report"].label.utf8)) as? [[String: Any]])
        XCTAssertEqual(receipts.count, 2)
        for receipt in receipts {
            let id = try XCTUnwrap(receipt["submissionId"] as? String)
            XCTAssertNil(try accepted(id)["screenshot"])
            XCTAssertNil(try replayState(id, waitForRecord: false))
        }
    }
    private func waitForPreview() {
        let condition = XCTNSPredicateExpectation(predicate: NSPredicate(format:
            "label CONTAINS %@ OR label CONTAINS %@", "local only", "Video unavailable:"), object: app.staticTexts["test.previewStatus"])
        XCTAssertEqual(XCTWaiter.wait(for: [condition], timeout: 30), .completed, app.staticTexts["test.previewStatus"].label)
    }
    private func replayState(_ id: String, waitForRecord: Bool = true) throws -> [String: Any]? {
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline {
            let done = expectation(description: "Read replay state"); var row: [String: Any]?
            URLSession.shared.dataTask(with: URL(string: "http://127.0.0.1:8787/_test/submissions")!) { data, _, _ in
                defer { done.fulfill() }
                guard let data, let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
                row = (root["replays"] as? [[String: Any]])?.first { $0["submissionId"] as? String == id }
            }.resume()
            wait(for: [done], timeout: 5)
            if !waitForRecord { return row }
            if let row, row["status"] as? String != "pending" { return row }
            Thread.sleep(forTimeInterval: 0.1)
        }
        XCTFail("Replay did not reach ready or omitted state"); return nil
    }
}
