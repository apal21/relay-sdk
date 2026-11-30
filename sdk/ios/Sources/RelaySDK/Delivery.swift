import Foundation

struct RelayRuntimeConfiguration: Decodable, Sendable {
    let schemaVersion: Int
    let enabled: Bool
    let screenshotEnabled: Bool
    let uploadLimits: RelayUploadLimits
    private enum CodingKeys: String, CodingKey { case schemaVersion, enabled, screenshotEnabled, uploadLimits }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        schemaVersion = try values.decode(Int.self, forKey: .schemaVersion)
        enabled = try values.decode(Bool.self, forKey: .enabled)
        screenshotEnabled = try values.decode(Bool.self, forKey: .screenshotEnabled)
        uploadLimits = values.contains(.uploadLimits) ? try values.decode(RelayUploadLimits.self, forKey: .uploadLimits) : .fallback
    }
}

struct RelayUploadLimits: Decodable, Sendable {
    static let fallback = RelayUploadLimits(maxFiles: 10, maxFileBytes: 3 * 1024 * 1024, maxTotalFileBytes: 3 * 1024 * 1024)
    let maxFiles: Int
    let maxFileBytes: Int
    let maxTotalFileBytes: Int
    private enum CodingKeys: String, CodingKey { case maxFiles, maxFileBytes, maxTotalFileBytes }
    init(maxFiles: Int, maxFileBytes: Int, maxTotalFileBytes: Int) {
        self.maxFiles = maxFiles; self.maxFileBytes = maxFileBytes; self.maxTotalFileBytes = maxTotalFileBytes
    }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        maxFiles = try values.decode(Int.self, forKey: .maxFiles)
        maxFileBytes = try values.decode(Int.self, forKey: .maxFileBytes)
        maxTotalFileBytes = try values.decode(Int.self, forKey: .maxTotalFileBytes)
        guard [maxFiles, maxFileBytes, maxTotalFileBytes].allSatisfy({ $0 >= 0 && $0 <= 9_007_199_254_740_991 }) else {
            throw RelaySendError(.configuration, "Upload limits must be nonnegative safe integers.")
        }
    }
}

struct RelayDelivery: Sendable {
    let configuration: RelayConfiguration
    let session: URLSession

    static func makeSession(timeout: TimeInterval) -> URLSession {
        let settings = URLSessionConfiguration.ephemeral
        settings.timeoutIntervalForRequest = timeout; settings.timeoutIntervalForResource = timeout
        settings.httpCookieStorage = nil; settings.httpShouldSetCookies = false
        settings.urlCredentialStorage = nil; settings.urlCache = nil
        settings.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: settings, delegate: NoRelayRedirects(), delegateQueue: nil)
    }

    func loadConfiguration() async throws -> RelayRuntimeConfiguration {
        var request = URLRequest(url: try configuration.endpoint(), timeoutInterval: configuration.requestTimeout)
        request.setValue(configuration.publishableKey, forHTTPHeaderField: "X-Relay-Key")
        let data = try await send(request)
        do {
            let value = try JSONDecoder().decode(RelayRuntimeConfiguration.self, from: data)
            guard value.schemaVersion == 2 else { throw RelaySendError(.configuration, "Unsupported relay configuration version.") }
            return value
        } catch let error as RelaySendError { throw error }
        catch { throw RelaySendError(.configuration, "Invalid relay configuration response.") }
    }

    func submit(_ envelope: RelayEnvelope, form: RelayFormData? = nil) async throws -> RelayReceipt {
        try Task.checkCancellation()
        var metadata = try JSONSerialization.jsonObject(with: JSONEncoder().encode(envelope)) as! [String: Any]
        if let screenshot = envelope.screenshot {
            guard screenshot.byteSize <= 8 * 1024 * 1024 else { throw RelaySendError(.screenshotTooLarge, "Screenshot exceeds 8 MiB. Retry with screenshotEnabled: false.") }
            let body = try JSONSerialization.data(withJSONObject: ["submissionId": envelope.submissionId,
                "screenshot": ["mimeType": screenshot.mimeType, "width": screenshot.width, "height": screenshot.height, "byteSize": screenshot.byteSize]])
            let ticket: UploadTicket = try decode(try await send(apiRequest(action: "uploads", body: body)))
            if let receipt = ticket.receipt { return try validateReceipt(receipt, submissionID: envelope.submissionId) }
            guard let id = ticket.uploadId, !id.isEmpty, let url = ticket.url,
                  ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host?.isEmpty == false,
                  url.user == nil, url.password == nil, url.fragment == nil, let fields = ticket.fields,
                  let expiry = ticket.expiresAt, date(expiry) != nil else {
                throw RelaySendError(.delivery, "Invalid screenshot upload ticket.")
            }
            try Task.checkCancellation()
            let boundary = "RelaySDK-\(UUID().uuidString)"
            var upload = URLRequest(url: url, timeoutInterval: configuration.requestTimeout)
            upload.httpMethod = "POST"
            upload.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
            upload.httpBody = try multipartBody(fields: fields, screenshot: screenshot, boundary: boundary)
            _ = try await send(upload, screenshotUpload: true)
            metadata["uploadId"] = id
        }
        try Task.checkCancellation()
        let body = try JSONSerialization.data(withJSONObject: metadata)
        guard body.count <= 128 * 1024 else { throw RelaySendError(.invalidData, "Submission exceeds 128 KiB.") }
        var request = try apiRequest(body: body)
        if let form {
            let boundary = "RelaySDK-\(UUID().uuidString)"
            request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
            request.httpBody = try form.encoded(metadata: body, boundary: boundary)
        }
        let response: ReceiptResponse = try decode(try await send(request))
        return try validateReceipt(response.receipt, submissionID: envelope.submissionId)
    }

    private func apiRequest(action: String = "", body: Data) throws -> URLRequest {
        var request = URLRequest(url: try configuration.endpoint(action: action), timeoutInterval: configuration.requestTimeout)
        request.httpMethod = "POST"; request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(configuration.publishableKey, forHTTPHeaderField: "X-Relay-Key"); request.httpBody = body
        return request
    }

    private func send(_ request: URLRequest, screenshotUpload: Bool = false) async throws -> Data {
        try Task.checkCancellation()
        let (bytes, response) = try await session.bytes(for: request)
        defer { bytes.task.cancel() }
        try Task.checkCancellation()
        guard let response = response as? HTTPURLResponse else { throw RelaySendError(.delivery, "Invalid HTTP response.") }
        guard (200..<300).contains(response.statusCode) else {
            if screenshotUpload && response.statusCode == 413 { throw RelaySendError(.screenshotTooLarge, "Screenshot exceeds the server limit. Retry with screenshotEnabled: false.") }
            throw RelaySendError(.delivery, "Relay request failed (HTTP \(response.statusCode)).")
        }
        guard response.expectedContentLength <= 64 * 1024 else { throw RelaySendError(.delivery, "Relay response exceeds 64 KiB.") }
        return try await withTaskCancellationHandler(operation: {
            var data = Data()
            for try await byte in bytes {
                try Task.checkCancellation()
                guard data.count < 64 * 1024 else { throw RelaySendError(.delivery, "Relay response exceeds 64 KiB.") }
                data.append(byte)
            }
            try Task.checkCancellation()
            return data
        }, onCancel: { bytes.task.cancel() })
    }

    private func decode<Value: Decodable>(_ data: Data) throws -> Value {
        do { return try JSONDecoder().decode(Value.self, from: data) }
        catch { throw RelaySendError(.delivery, "Invalid relay response.") }
    }

    private func validateReceipt(_ receipt: RelayReceipt?, submissionID: String) throws -> RelayReceipt {
        guard let receipt, receipt.submissionID == submissionID, !receipt.id.isEmpty,
              date(receipt.receivedAt) != nil else { throw RelaySendError(.delivery, "Invalid submission receipt.") }
        return receipt
    }

    private func date(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let result = formatter.date(from: text) { return result }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: text)
    }

    private func multipartBody(fields: [String: String], screenshot: RelayScreenshot, boundary: String) throws -> Data {
        var body = Data()
        for name in fields.keys.sorted() {
            let invalid = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "\"\\"))
            guard !name.isEmpty, name != "file", name.rangeOfCharacter(from: invalid) == nil else { throw RelaySendError(.delivery, "Invalid upload field.") }
            body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(fields[name]!)\r\n".utf8))
        }
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"relay.png\"\r\nContent-Type: image/png\r\n\r\n".utf8))
        body.append(screenshot.data); body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        return body
    }
}

private struct ReceiptResponse: Decodable { let receipt: RelayReceipt }
private struct UploadTicket: Decodable {
    let uploadId: String?
    let url: URL?
    let fields: [String: String]?
    let expiresAt: String?
    let receipt: RelayReceipt?
}

private final class NoRelayRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}
