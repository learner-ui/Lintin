import CryptoKit
import Foundation

enum ProductionPromptError: Error, Equatable {
    case invalidResource, unknownPrompt, invalidValues
}

/// Versioned prompt data, not an output validator, provider selector or task runner.
struct ProductionPrompt: Decodable {
    struct Part: Decodable {
        let literal: String?
        let field: String?
    }
    struct Rendered: Equatable {
        let promptID: String
        let version: String
        let system: String
        let user: String
    }
    let promptId: String
    let version: String
    let inputSchema: String
    let outputSchema: String
    let systemTemplate: String
    let userTemplate: String
    let constraints: [String]
    let changelog: String
    let requiredFields: [String]
    let systemParts: [Part]
    let userParts: [Part]

    func validate() throws {
        let fields = Set(requiredFields)
        guard fields.count == requiredFields.count,
              fields.allSatisfy({ $0.range(of: "^[A-Za-z_][A-Za-z0-9_]*$", options: .regularExpression) != nil }),
              !version.isEmpty, !inputSchema.isEmpty, !outputSchema.isEmpty else {
            throw ProductionPromptError.invalidResource
        }
        var used = Set<String>()
        for (parts, template) in [(systemParts, systemTemplate), (userParts, userTemplate)] {
            var reconstructed = ""
            for part in parts {
                switch (part.literal, part.field) {
                case let (.some(literal), .none): reconstructed += literal
                case let (.none, .some(field)) where fields.contains(field):
                    reconstructed += "{" + field + "}"
                    used.insert(field)
                default: throw ProductionPromptError.invalidResource
                }
            }
            guard reconstructed == template else { throw ProductionPromptError.invalidResource }
        }
        guard used == fields else { throw ProductionPromptError.invalidResource }
    }

    func render(_ values: [String: String]) throws -> Rendered {
        guard Set(values.keys) == Set(requiredFields) else { throw ProductionPromptError.invalidValues }
        func replace(_ parts: [Part]) throws -> String {
            // One pass: quoted JSON/transcript braces must never become new template inputs.
            try parts.map { part in
                if let literal = part.literal { return literal }
                guard let field = part.field, let value = values[field] else {
                    throw ProductionPromptError.invalidResource
                }
                return value
            }.joined()
        }
        return try Rendered(promptID: promptId, version: version,
                        system: replace(systemParts), user: replace(userParts))
    }
}

/// Loads only build-time registry defaults. No network, database, Keychain or Bridge.
struct ProductionPromptCatalog {
    private struct Manifest: Decodable {
        struct Entry: Decodable {
            let promptId: String
            let version: String
            let path: String
            let sha256: String
        }
        let formatVersion: Int
        let selection: String
        let prompts: [Entry]
    }
    private let prompts: [String: ProductionPrompt]
    var promptIDs: [String] { prompts.keys.sorted() }

    static func bundled() throws -> Self {
        guard let root = Bundle.module.url(forResource: "Prompts", withExtension: nil) else {
            throw ProductionPromptError.invalidResource
        }
        return try Self { try Data(contentsOf: root.appendingPathComponent($0)) }
    }

    init(readResource: (String) throws -> Data) throws {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        func bounded(_ path: String) throws -> Data {
            let data = try readResource(path)
            guard data.count <= 1_048_576 else { throw ProductionPromptError.invalidResource }
            return data
        }
        let manifest = try decoder.decode(Manifest.self, from: bounded("manifest.json"))
        guard manifest.formatVersion == 1, manifest.selection == "registry_defaults_only",
              !manifest.prompts.isEmpty, manifest.prompts.count <= 100 else {
            throw ProductionPromptError.invalidResource
        }
        var loaded: [String: ProductionPrompt] = [:]
        for entry in manifest.prompts {
            guard entry.promptId.range(of: "^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$", options: .regularExpression) != nil,
                  entry.path == entry.promptId + "/prompt.json", loaded[entry.promptId] == nil else {
                throw ProductionPromptError.invalidResource
            }
            let data = try bounded(entry.path)
            let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
            guard digest == entry.sha256 else { throw ProductionPromptError.invalidResource }
            let prompt = try decoder.decode(ProductionPrompt.self, from: data)
            guard prompt.promptId == entry.promptId, prompt.version == entry.version else {
                throw ProductionPromptError.invalidResource
            }
            try prompt.validate()
            loaded[entry.promptId] = prompt
        }
        prompts = loaded
    }

    func prompt(_ id: String) throws -> ProductionPrompt {
        guard let prompt = prompts[id] else { throw ProductionPromptError.unknownPrompt }
        return prompt
    }
}
