import Foundation
import XCTest
@testable import LintinCore

final class TranscriptCleanupRulesTests: XCTestCase {
    func testProductionRuleParity() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource:"TranscriptCleanupParity",withExtension:"json"))
        let cases = try JSONSerialization.jsonObject(with:Data(contentsOf:url)) as! [[String:Any]]
        for (index,item) in cases.enumerated() {
            let op = item["op"] as! String, args = item["args"] as! [Any], source = args[0] as? String ?? "output"
            let actual: Any
            switch op {
            case "context": actual = TranscriptCleanupValidation.applyContext(args[0] as! [String: Any], terms: args[1] as! [String])
            case "batches":
                let segments = (args[0] as! [[String: Any]]).map { row in
                    TranscriptSegment(index: Int(row["id"] as! String)!, start: (row["start_seconds"] as! NSNumber).doubleValue,
                        end: (row["end_seconds"] as! NSNumber).doubleValue, text: row["text"] as! String, speaker: row["speaker"] as? String)
                }
                actual = try TranscriptCleanupGeneration.batches(segments, maximumCharacters: args[1] as! Int)
            case "phonetic": actual = try TranscriptCleanupPhonetics.supported(source,args[1] as! String)
            case "suspicious": actual = TranscriptCleanupValidation.suspicious(source,args[1] as! String)
            case "validate":
                do { actual = try TranscriptCleanupValidation.validate(args[0],sources:args[1] as! [[String:Any]],context:args[2] as! [String]) }
                catch { actual = ["invalid":true] }
            case "parse": actual = TranscriptCleanupNumbers.parse(source) as Any? ?? NSNull()
            case "format": let (text,changes) = TranscriptCleanupNumbers.format(source); actual = ["text":text,"changes":changes]
            case "numeric": actual = TranscriptCleanupNumbers.lossless(source,args[1] as! String)
            case "punctuation": actual = TranscriptCleanupText.punctuation(source,args[1] as! String)
            case "merge": actual = TranscriptCleanupText.tokenMerge(source,args[1] as! String)
            case "replay": actual = TranscriptCleanupText.replay(source,args[1] as! [[String:Any]]) as Any? ?? NSNull()
            default: XCTFail("Unknown operation");continue
            }
            let a = try JSONSerialization.data(withJSONObject:actual,options:[.fragmentsAllowed,.sortedKeys])
            let b = try JSONSerialization.data(withJSONObject:item["expected"]!,options:[.fragmentsAllowed,.sortedKeys])
            XCTAssertEqual(String(decoding:a,as:UTF8.self),String(decoding:b,as:UTF8.self),"case \(index) \(op) \(source)")
        }
    }
}
