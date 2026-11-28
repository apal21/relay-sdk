import SwiftUI
import UIKit

public extension View {
    /// Attach once per client. The anchor supplies the actual hosting window; no scene scanning.
    @MainActor
    func feedbackSheet(isPresented: Binding<Bool>, client: FeedbackClient) -> some View {
        background(FeedbackPresentationAnchor(isPresented: isPresented, client: client)
            .id(ObjectIdentifier(client)).frame(width: 0, height: 0))
    }
}

@MainActor
private struct FeedbackPresentationAnchor: UIViewControllerRepresentable {
    @Binding var isPresented: Bool
    let client: FeedbackClient

    func makeCoordinator() -> Coordinator { Coordinator(client: client, binding: $isPresented) }
    func makeUIViewController(context: Context) -> AnchorController {
        let controller = AnchorController()
        controller.ready = { [weak coordinator = context.coordinator, weak controller] in
            guard let controller else { return }; coordinator?.update(from: controller)
        }
        return controller
    }
    func updateUIViewController(_ controller: AnchorController, context: Context) {
        context.coordinator.binding = $isPresented
        // SwiftUI may call update before attaching the anchor to its host window.
        DispatchQueue.main.async { [weak coordinator = context.coordinator, weak controller] in
            guard let controller else { return }; coordinator?.update(from: controller)
        }
    }
    static func dismantleUIViewController(_ uiViewController: AnchorController, coordinator: Coordinator) {
        uiViewController.ready = nil
        coordinator.deactivate()
    }

    @MainActor final class Coordinator {
        let client: FeedbackClient
        var binding: Binding<Bool>
        var openedHere = false
        private var active = true
        init(client: FeedbackClient, binding: Binding<Bool>) {
            self.client = client; self.binding = binding
            client.didClose = { [weak self] in self?.openedHere = false; self?.binding.wrappedValue = false }
        }
        func deactivate() {
            active = false
            if openedHere { client.close() }
            client.didClose = nil
        }
        func update(from anchor: UIViewController) {
            guard active else { return }
            if !binding.wrappedValue { if openedHere { client.close() }; return }
            guard !client.isOpen, let window = anchor.viewIfLoaded?.window,
                  let root = window.rootViewController else { return }
            let result = client.open(from: FeedbackClient.visiblePresenter(from: root))
            if result == .presented { openedHere = true }
            else if result != .alreadyOpen { binding.wrappedValue = false }
        }
    }
    final class AnchorController: UIViewController {
        var ready: (() -> Void)?
        override func viewDidAppear(_ animated: Bool) { super.viewDidAppear(animated); ready?() }
    }
}
