#if canImport(UIKit)
import ObjectiveC
import UIKit

/// Containers explicitly forward the visible child's actions when its page replaces them.
@MainActor
protocol InspectorNavigationActionContainer: AnyObject {
    func inspectorActionsDidChange(in child: UIViewController)
}

/// Keeps page actions independent of their visible representation and the fixed exit control.
@MainActor
final class InspectorNavigationActions: NSObject {
    private static var key: UInt8 = 0
    private weak var owner: UIViewController?
    var items: [UIBarButtonItem] = []
    var close: UIBarButtonItem?
    private var minimize: UIBarButtonItem?
    private lazy var more = UIBarButtonItem(image: UIImage(systemName: "ellipsis"), style: .plain,
                                           target: self, action: #selector(openMenu))

    static func state(for owner: UIViewController) -> InspectorNavigationActions {
        if let state = objc_getAssociatedObject(owner, &key) as? InspectorNavigationActions { return state }
        let state = InspectorNavigationActions(); state.owner = owner
        objc_setAssociatedObject(owner, &key, state, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        return state
    }

    func render() {
        guard let owner else { return }
        var exit = close
        if let navigation = owner.navigationController as? InspectorNavigationController,
           navigation.session != nil, !navigation.transientPanel {
            if minimize == nil { minimize = navigation.minimizeItem() }
            minimize?.accessibilityLabel = InspectorLocalization.text("ui_minimize"); exit = minimize
        }
        let actions = items
        more.accessibilityLabel = InspectorLocalization.text("ui_actions")
        more.accessibilityIdentifier = "Osservio.MoreActions"
        let visible = actions.count > (exit == nil ? 2 : 1) ? [more] : Array(actions.reversed())
        // UIKit's trailing items are ordered from the outside edge inward.
        let result = (exit.map { [$0] } ?? []) + visible
        for item in result { InspectorTheme.apply(item) }
        let existing = owner.navigationItem.rightBarButtonItems ?? []
        if existing.count != result.count || !zip(existing, result).allSatisfy({ $0 === $1 }) {
            owner.navigationItem.rightBarButtonItems = result.isEmpty ? nil : result
        }
    }

    // An action inside More has no bar button view of its own. Resolve the
    // current presentation anchor after asynchronous work, not on menu open.
    func presentationAnchor(for action: UIBarButtonItem) -> UIBarButtonItem? {
        guard let owner, let navigation = owner.navigationController, !navigation.isNavigationBarHidden,
              navigation.navigationBar.window != nil, navigation.navigationBar.topItem === owner.navigationItem,
              items.contains(where: { $0 === action }) else { return nil }
        return owner.navigationItem.rightBarButtonItems?.first { $0 === action || $0 === more }
    }

    @objc private func openMenu() {
        guard let owner else { return }
        let panel = InspectorActionPanel(title: InspectorLocalization.text("ui_actions"), message: nil)
        for item in items where item.accessibilityIdentifier != "Osservio.CloseInspector" {
            var action = InspectorActionPanel.Action(title: item.accessibilityLabel ?? item.title ?? "",
                style: item.accessibilityIdentifier == "Osservio.DestructiveAction" ? .destructive : .default) { [weak item] _ in
                guard let item, item.isEnabled, let selector = item.action else { return }
                UIApplication.shared.sendAction(selector, to: item.target, from: item, for: nil)
            }
            action.image = item.image; action.isEnabled = item.isEnabled
            panel.addAction(action)
        }
        owner.inspectorPresent(panel)
    }
}
#endif
