import UIKit

// UIKit can lay out and scroll text on the host. Stand in only for the
// responder and gesture state supplied by an interactive window.
private final class NoteField: UITextView {
  var editing = true
  var simulatedDrag = false
  override var isFirstResponder: Bool { editing }
  override var isDragging: Bool { simulatedDrag }
}

@main
private struct NoteCaretProbe {
  @MainActor static func main() {
    let draft = "River notebook. " + String(repeating: "Reeds drift beside the blue bridge. ", count: 7) + "Ready.\nCedar"
    for (fontSize, suffix) in [(17.0, ""), (17.0, " in the middle. More writing follows."), (61.0, "")] {
      let host = UIView()
      let field = NoteField(frame: CGRect(x: 16, y: 228, width: 370, height: 318))
      host.addSubview(field)
      field.textContainer.lineFragmentPadding = 0
      field.font = .systemFont(ofSize: fontSize)
      field.textContainerInset = UIEdgeInsets(top: 2, left: 14, bottom: 16, right: 14)
      field.text = draft + suffix
      let cursor = NSRange(location: draft.utf16.count, length: 0)
      field.selectedRange = cursor
      func caret() -> CGRect { field.caretRect(for: field.selectedTextRange!.end) }
      field.layoutIfNeeded()
      field.scrollRectToVisible(caret(), animated: false)
      precondition(field.bounds.contains(caret()), "caret should start visible")

      field.frame = CGRect(x: 470, y: 16, width: 270, height: 162)
      field.textContainerInset.bottom = 2
      field.layoutIfNeeded()
      precondition(!field.bounds.contains(caret()), "resize must move the typed line outside the viewport")
      let before = field.contentOffset
      field.editing = false
      revealNoteCaret(in: host)
      precondition(field.contentOffset == before)
      field.editing = true
      field.simulatedDrag = true
      revealNoteCaret(in: host)
      precondition(field.contentOffset == before)
      field.simulatedDrag = false

      revealNoteCaret(in: host)
      guard field.bounds.contains(caret()) else {
        print("caret \(caret()) outside \(field.bounds) after resize")
        exit(1)
      }
      precondition(field.selectedRange == cursor && field.text == draft + suffix)
      let revealed = field.contentOffset
      revealNoteCaret(in: host)
      precondition(field.contentOffset == revealed)
      field.selectedRange = NSRange(location: cursor.location - 5, length: 5)
      field.contentOffset = .zero
      revealNoteCaret(in: host)
      precondition(field.contentOffset == .zero && field.selectedRange.length == 5)
      print("font \(fontSize), selected \(cursor.location)/\(field.text.utf16.count), scroll \(before.y) -> \(revealed.y)")
    }
  }
}
