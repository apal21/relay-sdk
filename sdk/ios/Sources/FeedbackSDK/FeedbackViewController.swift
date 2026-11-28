import UIKit

@MainActor
final class FeedbackViewController: UIViewController, UITextViewDelegate, UIAdaptivePresentationControllerDelegate {
    var onClose: (() -> Void)?
    var onSubmit: ((String) -> Void)?
    var onRemoveScreenshot: (() -> Void)?
    var onDismiss: (() -> Void)?
    private var screenshot: FeedbackScreenshot?
    private let textView = UITextView()
    private let imageView = UIImageView()
    private let imageStack = UIStackView()
    private let submitButton = UIButton(type: .system)
    private let closeButton = UIButton(type: .system)
    private let removeButton = UIButton(type: .system)
    private let statusLabel = UILabel()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private var submitting = false

    init(screenshot: FeedbackScreenshot?) {
        self.screenshot = screenshot
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("Use init(screenshot:)") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let scroll = UIScrollView()
        scroll.keyboardDismissMode = .interactive
        scroll.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        let stack = UIStackView()
        stack.axis = .vertical; stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(stack)
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 24),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
            stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -20),
            stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -40)
        ])
        let heading = UILabel()
        heading.text = "Send feedback"; heading.font = .preferredFont(forTextStyle: .title2)
        heading.adjustsFontForContentSizeCategory = true; heading.numberOfLines = 0
        heading.accessibilityTraits = .header
        closeButton.setTitle("Close", for: .normal)
        closeButton.titleLabel?.font = .preferredFont(forTextStyle: .body)
        closeButton.titleLabel?.adjustsFontForContentSizeCategory = true
        closeButton.accessibilityIdentifier = "feedback.close"
        closeButton.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)
        closeButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        closeButton.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        closeButton.setContentHuggingPriority(.defaultHigh, for: .horizontal)
        closeButton.setContentCompressionResistancePriority(.required, for: .horizontal)
        let header = UIStackView(arrangedSubviews: [heading, closeButton])
        header.spacing = 12; header.alignment = .top
        stack.addArrangedSubview(header)

        let label = UILabel()
        label.text = "Feedback"; label.font = .preferredFont(forTextStyle: .headline)
        label.adjustsFontForContentSizeCategory = true; label.numberOfLines = 0
        stack.addArrangedSubview(label)
        textView.font = .preferredFont(forTextStyle: .body)
        textView.adjustsFontForContentSizeCategory = true
        textView.backgroundColor = .secondarySystemBackground
        textView.textColor = .label
        textView.layer.cornerRadius = 10
        textView.textContainerInset = UIEdgeInsets(top: 12, left: 10, bottom: 12, right: 10)
        textView.accessibilityLabel = "Feedback"
        textView.accessibilityHint = "Describe your feedback. Required."
        textView.accessibilityIdentifier = "feedback.message"
        textView.delegate = self
        textView.heightAnchor.constraint(greaterThanOrEqualToConstant: 160).isActive = true
        stack.addArrangedSubview(textView)

        imageStack.axis = .vertical; imageStack.spacing = 8
        let imageLabel = UILabel()
        imageLabel.text = "Screenshot"; imageLabel.font = .preferredFont(forTextStyle: .headline)
        imageLabel.adjustsFontForContentSizeCategory = true
        imageStack.addArrangedSubview(imageLabel)
        imageView.contentMode = .scaleAspectFit
        imageView.clipsToBounds = true
        imageView.isAccessibilityElement = true
        imageView.accessibilityLabel = "Screenshot captured before opening this form"
        imageView.accessibilityIdentifier = "feedback.screenshot"
        imageView.heightAnchor.constraint(equalToConstant: 220).isActive = true
        imageStack.addArrangedSubview(imageView)
        removeButton.setTitle("Remove screenshot", for: .normal)
        removeButton.titleLabel?.font = .preferredFont(forTextStyle: .body)
        removeButton.titleLabel?.adjustsFontForContentSizeCategory = true
        removeButton.accessibilityIdentifier = "feedback.removeScreenshot"
        removeButton.addTarget(self, action: #selector(removeTapped), for: .touchUpInside)
        removeButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        imageStack.addArrangedSubview(removeButton)
        imageView.image = screenshot.flatMap { UIImage(data: $0.data) }
        imageStack.isHidden = imageView.image == nil
        stack.addArrangedSubview(imageStack)

        statusLabel.font = .preferredFont(forTextStyle: .body)
        statusLabel.adjustsFontForContentSizeCategory = true
        statusLabel.numberOfLines = 0
        statusLabel.accessibilityIdentifier = "feedback.status"
        statusLabel.isHidden = true
        let status = UIStackView(arrangedSubviews: [spinner, statusLabel])
        status.spacing = 8; status.alignment = .center
        stack.addArrangedSubview(status)
        var buttonConfig = UIButton.Configuration.filled()
        buttonConfig.title = "Submit"; buttonConfig.cornerStyle = .medium
        submitButton.configuration = buttonConfig
        submitButton.titleLabel?.adjustsFontForContentSizeCategory = true
        submitButton.accessibilityIdentifier = "feedback.submit"
        submitButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true
        submitButton.addTarget(self, action: #selector(submitTapped), for: .touchUpInside)
        submitButton.isEnabled = false
        stack.addArrangedSubview(submitButton)
    }

    func setSubmitting(_ value: Bool, error: String? = nil) {
        submitting = value
        textView.isEditable = !value
        removeButton.isEnabled = !value
        submitButton.isEnabled = !value && !textView.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        statusLabel.text = value ? "Submitting…" : error
        statusLabel.textColor = error == nil ? .secondaryLabel : .systemRed
        statusLabel.isHidden = !value && error == nil
        value ? spinner.startAnimating() : spinner.stopAnimating()
        if let error { UIAccessibility.post(notification: .announcement, argument: error) }
    }

    func releaseScreenshot() { screenshot = nil; imageView.image = nil; imageStack.isHidden = true }
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed || presentingViewController == nil { onDismiss?() }
    }
    func textViewDidChange(_ textView: UITextView) {
        submitButton.isEnabled = !submitting && !textView.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { onDismiss?() }
    @objc private func closeTapped() { onClose?() }
    @objc private func submitTapped() { guard !submitting else { return }; onSubmit?(textView.text) }
    @objc private func removeTapped() {
        releaseScreenshot(); imageStack.isHidden = true; onRemoveScreenshot?()
        UIAccessibility.post(notification: .announcement, argument: "Screenshot removed")
    }
}
