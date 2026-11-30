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
    private func accepted() throws -> [String: Any] {
        wait("Accepted:")
        let id = try XCTUnwrap(status.label.split(separator: " ").last.map(String.init))
        let done = expectation(description: "read accepted submission"); var payload: [String: Any]?; var failure: Error?
        URLSession.shared.dataTask(with: URL(string: "http://localhost:8787/_test/submissions")!) { data, _, error in
            defer { done.fulfill() }; failure = error
            guard let data, let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let submissions = value["submissions"] as? [[String: Any]] else { return }
            payload = submissions.compactMap { $0["submission"] as? [String: Any] }.last { $0["submissionId"] as? String == id }
        }.resume()
        wait(for: [done], timeout: 5); XCTAssertNil(failure)
        return try XCTUnwrap(payload)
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
    }
    func testBackendAndHostScreenshotRestrictions() throws {
        relay("no-screenshot"); tap(app.buttons["test.send"]); XCTAssertNil(try accepted()["screenshot"])
        relay("contact"); tap(app.switches["test.screenshot"]); tap(app.buttons["test.send"]); XCTAssertNil(try accepted()["screenshot"])
    }
    func testDisabledAndMalformedConfigurationFail() {
        relay("disabled"); tap(app.buttons["test.send"]); wait("Error [disabled]")
        relay("invalid-config"); tap(app.buttons["test.send"]); wait("Error [configuration]")
    }
    func testFailureAndExplicitRetryKeepSubmissionID() throws {
        relay("fail-once"); tap(app.buttons["test.send"]); wait("Error [delivery]")
        let id = try XCTUnwrap(status.label.components(separatedBy: "Submission: ").last)
        tap(app.buttons["test.retry"]); let body = try accepted(); XCTAssertEqual(body["submissionId"] as? String, id)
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
        relay("wait"); tap(app.buttons["test.send"]); wait("Sending:"); tap(app.buttons["test.cancel"]); wait("Error [cancelled]")
        tap(app.buttons["test.destroy"]); wait("Destroyed.")
    }
}
