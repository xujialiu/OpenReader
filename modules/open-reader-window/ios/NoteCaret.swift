import UIKit

/// The supplied host is the Note's React Native TextInput. UIKit owns the
/// selection, line wrapping and scroll offset throughout the edit.
@MainActor
func revealNoteCaret(in host: UIView) {
  if let input = host as? UITextView {
    guard input.isFirstResponder, !input.isTracking, !input.isDragging, !input.isDecelerating,
          let selection = input.selectedTextRange, selection.isEmpty else { return }
    input.layoutIfNeeded()
    let caret = input.caretRect(for: selection.end)
    let visible = input.bounds.inset(by: input.adjustedContentInset)
    guard !visible.isEmpty, !caret.isEmpty, !visible.contains(caret) else { return }
    input.scrollRectToVisible(caret, animated: false)
  } else {
    for child in host.subviews { revealNoteCaret(in: child) }
  }
}
