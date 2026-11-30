import Foundation

public struct RelayConfiguration: Sendable {
    public let teamID: String
    public let relayID: String
    public let publishableKey: String
    public let baseURL: URL
    public let appID: String?
    public let appVersion: String?
    public let appBuild: String?
    public internal(set) var context: [String: JSONValue]
    /// A host privacy restriction; backend and per-send restrictions also apply.
    public let screenshotEnabled: Bool
    public let requestTimeout: TimeInterval

    public init(teamID: String, relayID: String, publishableKey: String, baseURL: URL = URL(string: "https://api.feedbackrelay.app")!,
                appID: String? = nil, appVersion: String? = nil, appBuild: String? = nil,
                context: [String: JSONValue] = [:], screenshotEnabled: Bool = true, requestTimeout: TimeInterval = 30) throws {
        guard let parts = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
              ["http", "https"].contains(parts.scheme?.lowercased() ?? ""), parts.host?.isEmpty == false,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              StrictJSON.validID(teamID), StrictJSON.validID(relayID), !publishableKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              publishableKey.rangeOfCharacter(from: .controlCharacters) == nil, requestTimeout.isFinite, requestTimeout > 0 else {
            throw RelaySendError(.configuration, "Provide a valid base URL, team ID, relay ID, publishable key and positive timeout.")
        }
        try StrictJSON.validate(.object(context), code: .invalidOptions)
        self.teamID = teamID; self.relayID = relayID; self.publishableKey = publishableKey; self.baseURL = baseURL
        self.appID = appID; self.appVersion = appVersion; self.appBuild = appBuild; self.context = context
        self.screenshotEnabled = screenshotEnabled; self.requestTimeout = requestTimeout
    }

    func endpoint(action: String = "") throws -> URL {
        var parts = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        var path = parts.percentEncodedPath
        while path.hasSuffix("/") { path.removeLast() }
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
        parts.percentEncodedPath = "\(path)/v1/sdk/teams/\(teamID.addingPercentEncoding(withAllowedCharacters: allowed)!)/relays/\(relayID.addingPercentEncoding(withAllowedCharacters: allowed)!)" + (action.isEmpty ? "" : "/\(action)")
        guard let result = parts.url else { throw RelaySendError(.configuration, "Invalid delivery URL.") }
        return result
    }
}
