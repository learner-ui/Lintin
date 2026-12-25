// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "LintinCore",
    platforms: [.iOS(.v17), .macOS(.v13)],
    products: [.library(name: "LintinCore", targets: ["LintinCore"])],
    dependencies: [.package(url: "https://github.com/groue/GRDB.swift.git", exact: "7.11.1"),
                   .package(url: "https://github.com/alexeichhorn/YouTubeKit.git", exact: "0.4.9")],
    targets: [
        .target(name: "LintinCore", dependencies: [.product(name: "GRDB", package: "GRDB.swift"),
                                                .product(name: "YouTubeKit", package: "YouTubeKit")],
                resources: [.copy("Resources/Prompts"), .copy("Resources/TranscriptCleanup"), .copy("Resources/Discovery")]),
        .testTarget(name: "LintinCoreTests", dependencies: ["LintinCore"],
                    resources: [.copy("Resources/EpisodeProgressParity.json"), .copy("Resources/PromptParity.json"),
                                .copy("Resources/ASRSentenceParity.json"),
                                .copy("Resources/ChapterIdentityParity.json"),
                                .copy("Resources/SpinePlanParity.json"),
                                .copy("Resources/EvidenceContextParity.json"),
                                .copy("Resources/LongEvidenceExcerptParity.json"),
                                .copy("Resources/HighlightParity.json"),
                                .copy("Resources/SpineEvidenceParity.json"),
                                .copy("Resources/ReadingEditParity.json"),
                                .copy("Resources/FinalValidationParity.json"),
                                .copy("Resources/KnowledgeChunkParity.json"),
                                .copy("Resources/TranscriptCleanupParity.json"),
                                .copy("Resources/OpenAICompatibleParity.json"),
                                .copy("Resources/YouTubeHistory.json"),
                                .copy("Resources/CatalogSpamParity.json")])
    ]
)
