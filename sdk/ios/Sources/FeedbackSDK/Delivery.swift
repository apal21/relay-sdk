import Foundation

/// Optional built-in delivery. Custom submission callbacks do not use these timeouts.
public struct FeedbackDeliveryConfiguration: Sendable {
    public let baseURL: URL
    public let projectID: String
    public let triggerID: String
    public let publishableKey: String
    public let requestTimeout: TimeInterval

    public init(baseURL: URL, projectID: String, triggerID: String, publishableKey: String,
                requestTimeout: TimeInterval = 30) throws {
        guard let components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
              ["http", "https"].contains(components.scheme?.lowercased() ?? ""),
              components.host?.isEmpty == false, components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil,
              !projectID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !triggerID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !publishableKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              publishableKey.rangeOfCharacter(from: .controlCharacters) == nil,
              requestTimeout.isFinite, requestTimeout > 0 else {
            throw FeedbackDeliveryError.invalidConfiguration
        }
        self.baseURL = baseURL; self.projectID = projectID; self.triggerID = triggerID
        self.publishableKey = publishableKey; self.requestTimeout = requestTimeout
    }

    fileprivate func endpoint(_ action: String) throws -> URL {
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        var path = components.percentEncodedPath
        while path.hasSuffix("/") { path.removeLast() }
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        guard let project = projectID.addingPercentEncoding(withAllowedCharacters: allowed),
              let trigger = triggerID.addingPercentEncoding(withAllowedCharacters: allowed) else {
            throw FeedbackDeliveryError.invalidConfiguration
        }
        components.percentEncodedPath = "\(path)/v1/sdk/projects/\(project)/triggers/\(trigger)" + (action.isEmpty ? "" : "/\(action)")
        guard let url = components.url else { throw FeedbackDeliveryError.invalidConfiguration }
        return url
    }
}

enum FeedbackDeliveryError: Error, LocalizedError {
    case invalidConfiguration, invalidResponse, screenshotTooLarge, rejected(Int)

    var errorDescription: String? {
        switch self {
        case .invalidConfiguration: return "Provide a valid feedback delivery URL, project, trigger, key and positive timeout."
        case .invalidResponse: return "Feedback delivery received an invalid response."
        case .screenshotTooLarge: return "Screenshot exceeds 8 MiB. Remove it and try again."
        case .rejected(let status): return "Feedback delivery failed (HTTP \(status))."
        }
    }
}

/// Each submission owns its ephemeral session. Closing the draft cancels the awaiting task,
/// and URLSession cancels its network request. No application-level retries are performed.
struct FeedbackDelivery {
    let configuration: FeedbackDeliveryConfiguration

    func loadConfiguration(session suppliedSession: URLSession? = nil) async throws -> FeedbackRuntimeConfiguration {
        let session = suppliedSession ?? makeSession()
        defer { if suppliedSession == nil { session.invalidateAndCancel() } }
        var request = URLRequest(url: try configuration.endpoint(""), timeoutInterval: configuration.requestTimeout)
        request.setValue(configuration.publishableKey, forHTTPHeaderField: "X-Feedback-Key")
        let data = try await send(request, session: session)
        guard data.count <= 16 * 1024 else { throw FeedbackDeliveryError.invalidResponse }
        let value = try JSONDecoder().decode(FeedbackRuntimeConfiguration.self, from: data)
        guard value.schemaVersion == 1 else { throw FeedbackDeliveryError.invalidResponse }
        return value
    }

    func submit(_ report: FeedbackReport, session suppliedSession: URLSession? = nil) async throws {
        try Task.checkCancellation()
        if let screenshot = report.screenshot, screenshot.byteSize > 8 * 1024 * 1024 {
            throw FeedbackDeliveryError.screenshotTooLarge
        }
        let session = suppliedSession ?? makeSession()
        defer { if suppliedSession == nil { session.invalidateAndCancel() } }
        var uploadID: String?
        if let screenshot = report.screenshot {
            let body = try JSONSerialization.data(withJSONObject: [
                "reportId": report.id,
                "screenshot": ["mimeType": screenshot.mimeType, "width": screenshot.width,
                               "height": screenshot.height, "byteSize": screenshot.byteSize]
            ])
            let data = try await send(apiRequest("uploads", body: body), session: session)
            let ticket = try decodeResponse(data)
            if let receipt = ticket.receipt {
                try validateReceipt(receipt, reportID: report.id)
                return
            }
            guard let id = ticket.uploadId, !id.isEmpty, let url = ticket.url,
                  ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host != nil,
                  url.user == nil, url.password == nil, let fields = ticket.fields else {
                throw FeedbackDeliveryError.invalidResponse
            }
            try Task.checkCancellation()
            let boundary = "FeedbackSDK-\(UUID().uuidString)"
            let multipart = try multipartBody(fields: fields, screenshot: screenshot, boundary: boundary)
            // This new request deliberately has no API key, cookies, or authorization header.
            var upload = URLRequest(url: url, timeoutInterval: configuration.requestTimeout)
            upload.httpMethod = "POST"
            upload.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
            upload.httpBody = multipart
            _ = try await send(upload, session: session, isScreenshotUpload: true)
            uploadID = id
        }
        try Task.checkCancellation()
        var metadata = try JSONSerialization.jsonObject(with: report.metadataJSONData()) as! [String: Any]
        if let uploadID { metadata["uploadId"] = uploadID }
        let body = try JSONSerialization.data(withJSONObject: metadata)
        let data = try await send(apiRequest("", body: body), session: session)
        try validateReceipt(decodeResponse(data).receipt, reportID: report.id)
    }

    private func decodeResponse(_ data: Data) throws -> UploadTicket {
        do { return try JSONDecoder().decode(UploadTicket.self, from: data) }
        catch { throw FeedbackDeliveryError.invalidResponse }
    }

    private func validateReceipt(_ receipt: DeliveryReceipt?, reportID: String) throws {
        guard let receipt, receipt.reportId == reportID, !receipt.eventId.isEmpty, !receipt.receivedAt.isEmpty else {
            throw FeedbackDeliveryError.invalidResponse
        }
    }

    private func makeSession() -> URLSession {
        let settings = URLSessionConfiguration.ephemeral
        settings.timeoutIntervalForRequest = configuration.requestTimeout
        settings.timeoutIntervalForResource = configuration.requestTimeout
        settings.httpCookieStorage = nil; settings.httpShouldSetCookies = false
        settings.urlCredentialStorage = nil; settings.urlCache = nil
        settings.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: settings, delegate: NoDeliveryRedirects(), delegateQueue: nil)
    }

    private func apiRequest(_ action: String, body: Data) throws -> URLRequest {
        var request = URLRequest(url: try configuration.endpoint(action), timeoutInterval: configuration.requestTimeout)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(configuration.publishableKey, forHTTPHeaderField: "X-Feedback-Key")
        request.httpBody = body
        return request
    }

    private func send(_ request: URLRequest, session: URLSession, isScreenshotUpload: Bool = false) async throws -> Data {
        try Task.checkCancellation()
        let (data, response) = try await session.data(for: request)
        try Task.checkCancellation()
        guard let response = response as? HTTPURLResponse else { throw FeedbackDeliveryError.invalidResponse }
        guard (200..<300).contains(response.statusCode) else {
            if isScreenshotUpload && response.statusCode == 413 { throw FeedbackDeliveryError.screenshotTooLarge }
            throw FeedbackDeliveryError.rejected(response.statusCode)
        }
        return data
    }

    private func multipartBody(fields: [String: String], screenshot: FeedbackScreenshot, boundary: String) throws -> Data {
        var body = Data()
        for name in fields.keys.sorted() {
            let invalid = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "\"\\"))
            guard !name.isEmpty, name != "file", name.rangeOfCharacter(from: invalid) == nil else {
                throw FeedbackDeliveryError.invalidResponse
            }
            body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(fields[name]!)\r\n".utf8))
        }
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"feedback.png\"\r\nContent-Type: image/png\r\n\r\n".utf8))
        body.append(screenshot.data)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        return body
    }
}

struct FeedbackRuntimeConfiguration: Decodable, Sendable {
    let schemaVersion: Int
    let type: FeedbackTriggerType
    let enabled: Bool
    let screenshotEnabled: Bool
    let shakeEnabled: Bool
}

private struct UploadTicket: Decodable {
    let uploadId: String?
    let url: URL?
    let fields: [String: String]?
    let receipt: DeliveryReceipt?
}

private struct DeliveryReceipt: Decodable {
    let eventId: String
    let reportId: String
    let receivedAt: String
}

private final class NoDeliveryRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
