import Foundation

/// A submitted interactive (A2UI) card reaches the bot as a user line: one
/// sentence for people, then the protocol's action message in a trailing
/// ```a2ui-action fence for the model (desktop `shared/a2ui/action.ts`).
/// Display projection only: the stored line keeps the fence.
public enum A2uiActionText {
    private static let fence = "\n\n```a2ui-action\n"

    /// The sentence a person reads; the text unchanged when it carries no action.
    public static func visible(_ text: String) -> String {
        guard let range = text.range(of: fence) else { return text }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.hasSuffix("```") ? String(text[..<range.lowerBound]) : text
    }
}
