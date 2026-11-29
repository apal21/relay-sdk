import Foundation

/// JSON-safe values. Non-finite numbers are rejected when context is installed/opened.
public enum JSONValue: Codable, Equatable, Sendable {
    case string(String), number(Double), bool(Bool), array([JSONValue]), object([String: JSONValue]), null

    public init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if value.decodeNil() { self = .null }
        else if let bool = try? value.decode(Bool.self) { self = .bool(bool) }
        else if let number = try? value.decode(Double.self) { self = .number(number) }
        else if let string = try? value.decode(String.self) { self = .string(string) }
        else if let array = try? value.decode([JSONValue].self) { self = .array(array) }
        else { self = .object(try value.decode([String: JSONValue].self)) }
    }

    public func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .string(let string): try value.encode(string)
        case .number(let number): try value.encode(number)
        case .bool(let bool): try value.encode(bool)
        case .array(let array): try value.encode(array)
        case .object(let object): try value.encode(object)
        case .null: try value.encodeNil()
        }
    }
}

public enum FeedbackTrigger: String, Codable, Sendable { case code, shake, shortcut }
public enum FeedbackSDKPlatform: String, Codable, Sendable { case ios, reactNative = "react-native" }
public enum FeedbackTriggerType: String, Codable, Sendable { case form, event }
public enum FeedbackInvocationStatus: String, Codable, Sendable { case presented, alreadyOpen, submitted }

public struct FeedbackInvocationOptions: Sendable {
    public var context: [String: JSONValue]?
    public var screenshotEnabled: Bool?
    public var reportID: String?
    public init(context: [String: JSONValue]? = nil, screenshotEnabled: Bool? = nil, reportID: String? = nil) {
        self.context = context; self.screenshotEnabled = screenshotEnabled; self.reportID = reportID
    }
}

public struct FeedbackInvocationResult: Encodable, Sendable {
    public let status: FeedbackInvocationStatus
    public let reportID: String?
    enum CodingKeys: String, CodingKey { case status; case reportID = "reportId" }
}

public struct FeedbackInvocationError: Error, LocalizedError, Sendable {
    public let reportID: String
    public var errorDescription: String? { "Could not submit the event. Retry using the same reportId." }
}

public struct FeedbackConfiguration: Sendable {
    public var appID: String?
    public var appVersion: String?
    public var appBuild: String?
    /// A host privacy restriction; true never overrides backend capture disabling.
    public var screenshotEnabled: Bool
    /// Local-mode preference. Connected clients use the backend shake setting.
    public var shakeEnabled: Bool
    public var sdkPlatform: FeedbackSDKPlatform

    public init(appID: String? = nil, appVersion: String? = nil, appBuild: String? = nil,
                screenshotEnabled: Bool = true, shakeEnabled: Bool = false,
                sdkPlatform: FeedbackSDKPlatform = .ios) {
        self.appID = appID; self.appVersion = appVersion; self.appBuild = appBuild
        self.screenshotEnabled = screenshotEnabled; self.shakeEnabled = shakeEnabled
        self.sdkPlatform = sdkPlatform
    }
}

public struct FeedbackOpenOptions: Sendable {
    public var context: [String: JSONValue]?
    public var screenshotEnabled: Bool?
    public var trigger: FeedbackTrigger

    public init(context: [String: JSONValue]? = nil, screenshotEnabled: Bool? = nil,
                trigger: FeedbackTrigger = .code) {
        self.context = context; self.screenshotEnabled = screenshotEnabled; self.trigger = trigger
    }
}

public enum FeedbackOpenResult: Equatable, Sendable {
    case presented, alreadyOpen, destroyed
    case unavailable(String)
}

public struct FeedbackScreenshot: Sendable {
    public let data: Data
    public let mimeType: String
    public let width: Int
    public let height: Int
    public var byteSize: Int { data.count }

    public init(data: Data, width: Int, height: Int) {
        self.data = data; self.mimeType = "image/png"; self.width = width; self.height = height
    }
}

public struct FeedbackApp: Codable, Sendable {
    public let id: String
    public let version: String?
    public let build: String?
    public init(id: String, version: String? = nil, build: String? = nil) {
        self.id = id; self.version = version; self.build = build
    }
}

public struct FeedbackSDKInfo: Codable, Sendable {
    public let name: String
    public let version: String
    public let platform: FeedbackSDKPlatform
    public init(platform: FeedbackSDKPlatform) {
        self.name = platform == .ios ? "feedback-ios" : "feedback-react-native"
        self.version = "0.1.0"; self.platform = platform
    }
}

/// The screenshot bytes are deliberately excluded from JSON serialization.
public struct FeedbackReport: Encodable, Sendable {
    public let type: FeedbackTriggerType
    public let id: String
    public let invokedAt: String
    public let trigger: FeedbackTrigger
    public let message: String
    public let app: FeedbackApp
    public let sdk: FeedbackSDKInfo
    public let device: [String: JSONValue]
    public let context: [String: JSONValue]
    public let screenshot: FeedbackScreenshot?
    public let data: FeedbackPayload?

    public init(id: String, invokedAt: String, trigger: FeedbackTrigger, message: String,
                app: FeedbackApp, sdk: FeedbackSDKInfo, device: [String: JSONValue],
                context: [String: JSONValue], screenshot: FeedbackScreenshot?, type: FeedbackTriggerType = .form, data: FeedbackPayload? = nil) {
        self.type = type; self.data = data
        self.id = id; self.invokedAt = invokedAt; self.trigger = trigger; self.message = message
        self.app = app; self.sdk = sdk; self.device = device; self.context = context; self.screenshot = screenshot
    }

    enum CodingKeys: String, CodingKey { case type, id, invokedAt, trigger, message, app, sdk, device, context, screenshot, data }
    private struct ScreenshotDescriptor: Encodable { let mimeType: String; let width: Int; let height: Int; let byteSize: Int }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(type, forKey: .type); try values.encodeIfPresent(data, forKey: .data)
        try values.encode(id, forKey: .id); try values.encode(invokedAt, forKey: .invokedAt)
        try values.encode(trigger, forKey: .trigger); try values.encode(message, forKey: .message)
        try values.encode(app, forKey: .app); try values.encode(sdk, forKey: .sdk)
        try values.encode(device, forKey: .device); try values.encode(context, forKey: .context)
        if let screenshot {
            try values.encode(ScreenshotDescriptor(mimeType: screenshot.mimeType, width: screenshot.width,
                                                  height: screenshot.height, byteSize: screenshot.byteSize), forKey: .screenshot)
        }
    }

    public func metadataJSONData() throws -> Data { try JSONEncoder().encode(self) }
}
