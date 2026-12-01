import XCTest

/// The app owns this screen; the SDK sends data without opening a form.
final class RelayTestAppUITests: XCTestCase {
    private var app: XCUIApplication!
    private var status: XCUIElement { app.staticTexts["test.status"] }
    override func setUpWithError() throws {
        continueAfterFailure = false; app = XCUIApplication(bundleIdentifier: "dev.relay.test.swift"); app.launch()
        XCTAssertTrue(status.waitForExistence(timeout: 20))
    }
    override func tearDownWithError() throws { app.terminate() }
    private func tap(_ element: XCUIElement) {
        for _ in 0..<8 { if element.isHittable { break }; if element.frame.minY < app.frame.minY + 80 { app.swipeDown() } else { app.swipeUp() } }
        XCTAssertTrue(element.isHittable, app.debugDescription); element.tap()
    }
    private func wait(_ text: String, timeout: TimeInterval = 15) {
        let condition = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", text), object: status)
        XCTAssertEqual(XCTWaiter.wait(for: [condition], timeout: timeout), .completed, status.label)
    }
    private func relay(_ id: String) {
        let field = app.textFields["test.relay"]; tap(field)
        let old = field.value as? String ?? ""; field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count) + id + "\n")
        XCTAssertFalse(app.keyboards.firstMatch.exists)
    }
    private func localRecords() throws -> [[String: Any]] {
        let value = try XCTUnwrap(app.textViews["test.collected"].value as? String)
        let records = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(value.utf8)) as? [[String: Any]])
        for record in records { assertSDK(try XCTUnwrap(record["submission"] as? [String: Any])) }
        return records
    }
    private func assertSDK(_ submission: [String: Any]) {
        let sdk = submission["sdk"] as? [String: Any]
        XCTAssertEqual(sdk?["version"] as? String, "0.1.1")
        XCTAssertEqual(sdk?["name"] as? String, "relay-ios")
        XCTAssertEqual(sdk?["platform"] as? String, "ios")
    }
    private func accepted() throws -> [String: Any] {
        wait("Accepted:")
        let id = try XCTUnwrap(status.label.split(separator: " ").last.map(String.init))
        let local = try XCTUnwrap(try localRecords().last?["submission"] as? [String: Any])
        XCTAssertEqual(local["submissionId"] as? String, id)
        let done = expectation(description: "read accepted submission"); var payload: [String: Any]?; var failure: Error?
        URLSession.shared.dataTask(with: URL(string: "http://localhost:8787/_test/submissions")!) { data, _, error in
            defer { done.fulfill() }; failure = error
            guard let data, let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let submissions = value["submissions"] as? [[String: Any]] else { return }
            payload = submissions.compactMap { $0["submission"] as? [String: Any] }.last { $0["submissionId"] as? String == id }
        }.resume()
        wait(for: [done], timeout: 5); XCTAssertNil(failure)
        let submission = try XCTUnwrap(payload); assertSDK(submission)
        return submission
    }
    func testOfflineSendShowsTheActualCollectedScreenshot() throws {
        let field = app.textFields["test.url"]; tap(field)
        let old = field.value as? String ?? ""; field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count) + "http://localhost:1\n")
        tap(app.buttons["test.connect"]); tap(app.buttons["test.send"]); wait("Error [delivery]")
        let image = app.images["test.screenshot.preview"]
        XCTAssertTrue(image.waitForExistence(timeout: 5)); XCTAssertTrue(image.isHittable)
        XCTAssertTrue(app.staticTexts["test.screenshot.status"].label.contains("captured locally"))
        XCTAssertNotNil((try localRecords().last?["submission"] as? [String: Any])?["screenshot"])
        tap(app.switches["test.screenshot"]); XCTAssertFalse(image.isHittable)
    }
    func testOfflineSendAutomaticallyPlaysLocalReplayDespiteDeliveryFailure() throws {
        let field = app.textFields["test.url"]; tap(field)
        let old = field.value as? String ?? ""; field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count) + "http://localhost:1\n")
        tap(app.switches["test.replay"]); tap(app.buttons["test.connect"]); wait("Ready")
        let fps = app.staticTexts["test.currentFPS"]
        let rate = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label MATCHES %@", "Auto · [1-5] FPS"), object: fps)
        XCTAssertEqual(XCTWaiter.wait(for: [rate], timeout: 5), .completed, fps.label)
        Thread.sleep(forTimeInterval: 2.1)
        tap(app.buttons["test.send"]); wait("Error [delivery]")
        let previewStatus = app.staticTexts["test.preview.status"]
        let played = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Local recording ready:", "Played "), object: previewStatus)
        XCTAssertEqual(XCTWaiter.wait(for: [played], timeout: 30), .completed, previewStatus.label)
        let seconds = previewStatus.label.components(separatedBy: "Played ").last?.components(separatedBy: " seconds").first.flatMap(Double.init)
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(seconds), 0.1)
        XCTAssertTrue(app.otherElements["test.preview.player"].isHittable)
        XCTAssertFalse(app.images["test.screenshot.preview"].isHittable)
        XCTAssertNil((try localRecords().last?["submission"] as? [String: Any])?["screenshot"])
    }
    func testOfflineRecordingPreviewPlaysBeforeAnySend() throws {
        let field = app.textFields["test.url"]; tap(field)
        let old = field.value as? String ?? ""; field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count) + "http://localhost:1\n")
        tap(app.switches["test.replay"]); tap(app.buttons["test.connect"]); wait("Ready")
        Thread.sleep(forTimeInterval: 2.1)
        tap(app.buttons["test.preview"])
        let previewStatus = app.staticTexts["test.preview.status"]
        let prepared = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Local recording ready:", "Played "), object: previewStatus)
        XCTAssertEqual(XCTWaiter.wait(for: [prepared], timeout: 30), .completed, previewStatus.label)
        let played = previewStatus.label.components(separatedBy: "Played ").last?.components(separatedBy: " seconds").first.flatMap(Double.init)
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(played), 0.1)
        XCTAssertTrue(try localRecords().isEmpty); XCTAssertFalse(status.label.contains("Accepted:"))
        XCTAssertTrue(app.otherElements["test.preview.player"].exists)
        tap(app.buttons["test.clearPreview"])
        XCTAssertEqual(previewStatus.label, "Preview cleared.")
        tap(app.buttons["test.send"]); wait("Error [delivery]")
        let battery = app.staticTexts["test.battery"].label
        XCTAssertTrue(battery.contains("%") || battery == "Battery: Unavailable (simulator)", battery)
    }
    func testLocalCollectedDataDoesNotRequireAnAvailableServer() throws {
        let field = app.textFields["test.url"]; tap(field)
        let old = field.value as? String ?? ""; field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count) + "http://localhost:1\n")
        tap(app.buttons["test.connect"]); tap(app.switches["test.screenshot"]); tap(app.buttons["test.send"])
        wait("Error [delivery]")
        let local = try XCTUnwrap(try localRecords().last?["submission"] as? [String: Any])
        XCTAssertEqual((local["data"] as? [String: Any])?["message"] as? String, "Hello from iOS")
        XCTAssertNotNil(local["device"]); XCTAssertNil(local["screenshot"])
        let battery = app.staticTexts["test.battery"].label
        XCTAssertTrue(battery.contains("%") || battery == "Battery: Unavailable (simulator)", battery)
        XCTAssertFalse(app.buttons["test.results"].exists)
        tap(app.buttons["test.clearCollected"]); XCTAssertTrue(try localRecords().isEmpty)
    }
    func testLocalCollectedHistoryKeepsOnlyFiveAttempts() throws {
        tap(app.switches["test.screenshot"])
        var previousID: String?
        for count in 1...6 {
            tap(app.buttons["test.send"]); wait("Accepted:")
            let records = try localRecords(); XCTAssertEqual(records.count, min(count, 5))
            let id = try XCTUnwrap((records.last?["submission"] as? [String: Any])?["submissionId"] as? String)
            XCTAssertNotEqual(id, previousID); previousID = id
        }
    }
    func testStrictJSONAndScreenshotAreAcceptedWithoutSDKUI() throws {
        tap(app.buttons["test.send"]); let body = try accepted()
        XCTAssertEqual(body["kind"] as? String, "data")
        XCTAssertEqual((body["data"] as? [String: Any])?["message"] as? String, "Hello from iOS")
        XCTAssertNotNil(body["screenshot"]); XCTAssertNotNil((body["device"] as? [String: Any])?["memoryTotalBytes"])
        XCTAssertEqual((body["context"] as? [String: Any])?["userId"] as? String, "sample-user")
        XCTAssertFalse(app.buttons["relay.close"].exists)
    }
    func testErrorAndCircularObjectUseDiagnosticEnvelope() throws {
        relay("diagnostic"); tap(app.buttons["test.error"])
        var body = try accepted(); XCTAssertEqual(body["kind"] as? String, "diagnostic")
        XCTAssertEqual((body["data"] as? [String: Any])?["type"] as? String, "error")
        XCTAssertFalse(String(describing: body).contains("must-be-redacted"))
        tap(app.buttons["test.object"]); body = try accepted()
        let value = try XCTUnwrap((body["data"] as? [String: Any])?["value"] as? [String: Any])
        XCTAssertEqual((value["next"] as? [String: Any])?["$ref"] as? String, "#")
    }
    func testMultipartFieldsFilesAndScreenshotAreAccepted() throws {
        tap(app.buttons["test.form"]); let body = try accepted()
        XCTAssertEqual(body["kind"] as? String, "data"); XCTAssertNotNil(body["screenshot"])
        let data = try XCTUnwrap(body["data"] as? [String: Any])
        XCTAssertEqual(data["tag"] as? [String], ["one", "two"])
        let attachments = try XCTUnwrap(body["attachments"] as? [[String: Any]])
        XCTAssertEqual(attachments.count, 3)
        XCTAssertEqual(attachments.compactMap { $0["mimeType"] as? String }, ["text/plain", "image/png", "application/pdf"])
        for file in attachments { XCTAssertGreaterThan(file["byteSize"] as? Int ?? 0, 0); XCTAssertEqual((file["sha256"] as? String)?.count, 64) }
        let fields = try XCTUnwrap(try localRecords().last?["formData"] as? [[String: Any]])
        XCTAssertEqual(fields.compactMap { $0["name"] as? String }, ["tag", "tag", "attachment", "attachment", "attachment"])
        XCTAssertEqual(fields.compactMap { ($0["file"] as? [String: Any])?["mimeType"] as? String }, ["text/plain", "image/png", "application/pdf"])
        XCTAssertNil((try localRecords().last?["submission"] as? [String: Any])?["data"])
    }
    func testLocalScreenshotProhibition() throws {
        tap(app.switches["test.screenshot"]); tap(app.buttons["test.send"]); XCTAssertNil(try accepted()["screenshot"])
    }
    func testUnknownRelayFailsWithoutFalseAcceptance() {
        relay("missing"); tap(app.buttons["test.send"]); wait("Error [delivery]")
    }
    func testFailureAndExplicitRetryKeepSubmissionID() throws {
        relay("fail-once"); tap(app.buttons["test.send"]); wait("Error [delivery]")
        let id = try XCTUnwrap(status.label.components(separatedBy: "Submission: ").last)
        tap(app.buttons["test.retry"]); let body = try accepted(); XCTAssertEqual(body["submissionId"] as? String, id)
    }
    func testRetryCannotEnableCaptureDisabledForTheOriginalSend() throws {
        relay("fail-once"); tap(app.switches["test.screenshot"])
        tap(app.buttons["test.send"]); wait("Error [delivery]")
        let id = try XCTUnwrap(status.label.components(separatedBy: "Submission: ").last)
        XCTAssertNil((try localRecords().last?["submission"] as? [String: Any])?["screenshot"])
        tap(app.switches["test.screenshot"]); tap(app.buttons["test.retry"])
        let body = try accepted()
        XCTAssertEqual(body["submissionId"] as? String, id)
        XCTAssertNil(body["screenshot"], "Retry must preserve the original capture prohibition even if the switch is enabled.")
        XCTAssertNil((try localRecords().last?["submission"] as? [String: Any])?["screenshot"])
    }
    func testChangingRelayDiscardsOldRetryAndUsesNewClient() throws {
        relay("fail-once"); tap(app.buttons["test.send"]); wait("Error [delivery]")
        let id = try XCTUnwrap(status.label.components(separatedBy: "Submission: ").last)
        relay("contact"); tap(app.buttons["test.retry"]); wait("Relay or connection changed.")
        tap(app.buttons["test.send"]); let body = try accepted()
        XCTAssertNotEqual(body["submissionId"] as? String, id)
    }
    func testUploadFailureRequiresExplicitScreenshotRemoval() throws {
        relay("upload-fail"); tap(app.buttons["test.send"]); wait("Error [delivery]")
        let id = try XCTUnwrap(status.label.components(separatedBy: "Submission: ").last)
        tap(app.switches["test.screenshot"]); tap(app.buttons["test.retry"])
        let body = try accepted(); XCTAssertEqual(body["submissionId"] as? String, id); XCTAssertNil(body["screenshot"])
    }
    func testCancellationAndDestroyLeaveAppScreenUsable() {
        relay("wait"); tap(app.buttons["test.send"]); wait("Sending"); tap(app.buttons["test.cancel"]); wait("Error [cancelled]")
        tap(app.buttons["test.destroy"]); wait("Destroyed.")
    }
    func testReplayOptInClearAndDestroyKeepEventDeliveryUsable() throws {
        tap(app.switches["test.replay"]); tap(app.buttons["test.connect"]); wait("Ready")
        Thread.sleep(forTimeInterval: 2.1)
        tap(app.buttons["test.send"]); let first = try accepted(); XCTAssertNil(first["screenshot"])
        let video = try XCTUnwrap(replayState(try XCTUnwrap(first["submissionId"] as? String)))
        XCTAssertTrue(["ready", "omitted"].contains(video["status"] as? String ?? ""))
        if video["status"] as? String == "ready" {
            let descriptor = try XCTUnwrap(video["video"] as? [String: Any]); XCTAssertEqual(descriptor["mimeType"] as? String, "video/mp4")
            XCTAssertLessThanOrEqual(descriptor["durationMs"] as? Double ?? .infinity, 10_000)
            XCTAssertEqual((video["sha256"] as? String)?.count, 64)
        } else { XCTAssertFalse((video["reason"] as? String ?? "").isEmpty) }
        tap(app.buttons["test.clearReplay"]); wait("Replay history cleared")
        tap(app.buttons["test.destroyReplay"]); wait("Recorder destroyed")
        tap(app.buttons["test.send"]); let second = try accepted(); XCTAssertNil(second["screenshot"])
        XCTAssertNil(try replayState(try XCTUnwrap(second["submissionId"] as? String), waitForRecord: false))
    }
    private func replayState(_ id: String, waitForRecord: Bool = true) throws -> [String: Any]? {
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline {
            let done = expectation(description: "Read replay state"); var replays: [[String: Any]]?; var failure: Error?
            URLSession.shared.dataTask(with: URL(string: "http://localhost:8787/_test/submissions")!) { data, _, error in
                defer { done.fulfill() }; failure = error
                guard let data, let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
                replays = root["replays"] as? [[String: Any]]
            }.resume()
            wait(for: [done], timeout: 5); XCTAssertNil(failure)
            let row = try XCTUnwrap(replays).first { $0["submissionId"] as? String == id }
            if !waitForRecord { return row }
            if let row, row["status"] as? String != "pending" { return row }
            Thread.sleep(forTimeInterval: 0.1)
        }
        XCTFail("Replay did not reach ready or omitted state"); return nil
    }
}
