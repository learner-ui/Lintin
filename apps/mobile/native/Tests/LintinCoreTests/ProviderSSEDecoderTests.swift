import Foundation
import XCTest
@testable import LintinCore

final class ProviderSSEDecoderTests: XCTestCase {
    private func decode(_ input: Data, maximumBytes: Int = 4096) throws -> [String] {
        var parser = ProviderSSEDecoder(maximumBytes: maximumBytes)
        var result: [String] = []
        for byte in input {
            if let event = try parser.append(byte) { result.append(String(decoding: event, as: UTF8.self)) }
        }
        return result
    }

    func testBytewiseUnicodeBOMCommentsAndMultipleDataLines() throws {
        let source = "\u{FEFF}: keepalive\r\nevent: response.output_text.delta\r\nid: ignored\r\ndata: 中文👩🏽‍💻\r\ndata:  é\r\n\r\n"
        XCTAssertEqual(try decode(Data(source.utf8)), ["中文👩🏽‍💻\n é"])
        for newline in ["\n", "\r", "\r\n"] {
            XCTAssertEqual(try decode(Data(("data:first" + newline + newline + "data: second" + newline + newline).utf8)),
                           ["first", "second"])
        }
    }

    func testEmptyDataAndIncompleteFramesAreNotInvented() throws {
        XCTAssertEqual(try decode(Data("\n:hello\n\ndata\n\ndata: \n\ndata: unfinished\n".utf8)), ["", ""])
        XCTAssertEqual(try decode(Data("data: no delimiter".utf8)), [])
    }

    func testActualWireBytesBoundIncludingCommentsAndInvalidUTF8() throws {
        let data = Data("data: yes\n\n".utf8)
        XCTAssertEqual(try decode(data, maximumBytes: data.count), ["yes"])
        XCTAssertThrowsError(try decode(data, maximumBytes: data.count - 1)) {
            XCTAssertEqual($0 as? ProviderTransportError, .responseTooLarge)
        }
        XCTAssertThrowsError(try decode(Data(":123456789".utf8), maximumBytes: 5))
        XCTAssertThrowsError(try decode(Data([100, 97, 116, 97, 58, 0xFF, 10, 10]))) {
            XCTAssertEqual($0 as? ProviderTransportError, .invalidResponse)
        }
    }
}
