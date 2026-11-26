import XCTest
@testable import CompanionCore

final class A2uiActionTextTests: XCTestCase {
    private let line = "@Coach Submitted “log_checkin” from the card.\n\n```a2ui-action\n" +
        "{\"version\":\"1.0\",\"action\":{\"name\":\"log_checkin\"},\"dataModel\":{}}\n```"

    func testShowsOnlyTheSentenceOfASubmittedCard() {
        XCTAssertEqual(A2uiActionText.visible(line), "@Coach Submitted “log_checkin” from the card.")
        XCTAssertEqual(AttachedMessageContent.parse(line).text, "@Coach Submitted “log_checkin” from the card.")
    }

    func testLeavesOrdinaryAndUnterminatedTextAlone() {
        XCTAssertEqual(A2uiActionText.visible("hello"), "hello")
        let open = "note\n\n```a2ui-action\n{\"partial\":"
        XCTAssertEqual(A2uiActionText.visible(open), open)
    }

    func testAnUnknownCardKindDecodesAndShowsItsFallbackText() throws {
        let payload = #"{"id":"m","role":"bot","kind":"a2ui","at":1,"text":"Interactive card — Mood.","a2ui":{"surfaceId":"s","components":[]}}"#
        let message = try JSONDecoder().decode(Message.self, from: Data(payload.utf8))
        XCTAssertEqual(message.kind, .unknown)
        XCTAssertEqual(message.text, "Interactive card — Mood.")
    }
}
