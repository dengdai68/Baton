import ExpoModulesCore
import UIKit

public final class BatonMentionLayerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("BatonMentionLayer")
    View(MentionLayer.self) {
      Prop("ranges") { (view: MentionLayer, offsets: [Int]) in
        view.offsets = offsets
        view.setNeedsLayout()
      }
      Prop("fillColor") { (view: MentionLayer, color: UIColor) in
        view.highlight.fillColor = color.cgColor
      }
    }
  }
}

// Keep the editor's attributed string and IME selection intact. UITextView supplies
// the individual visual runs, including wrapped names and bidirectional text.
private final class MentionLayer: ExpoView {
  var offsets: [Int] = []
  let highlight = CAShapeLayer()
  private weak var editor: UITextView?
  private var scroll: NSKeyValueObservation?

  private func textView(in view: UIView) -> UITextView? {
    if let input = view as? UITextView { return input }
    for child in view.subviews where child !== self {
      if let input = textView(in: child) { return input }
    }
    return nil
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let container = superview, let input = textView(in: container) else { return }
    if editor !== input {
      editor = input
      clipsToBounds = true
      layer.addSublayer(highlight)
      scroll = input.observe(\.bounds, options: [.new]) { [weak self] _, _ in
        self?.setNeedsLayout()
      }
    }
    let path = UIBezierPath()
    for index in stride(from: 0, to: offsets.count - 1, by: 2) {
      let start = offsets[index], end = offsets[index + 1]
      guard start >= 0, end > start, end <= input.textStorage.length,
            let a = input.position(from: input.beginningOfDocument, offset: start),
            let b = input.position(from: input.beginningOfDocument, offset: end),
            let range = input.textRange(from: a, to: b) else { continue }
      for run in input.selectionRects(for: range) where run.rect.width > 0 {
        path.append(UIBezierPath(roundedRect: convert(run.rect, from: input), cornerRadius: 4))
      }
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    highlight.frame = bounds
    highlight.path = path.cgPath
    CATransaction.commit()
  }
}
