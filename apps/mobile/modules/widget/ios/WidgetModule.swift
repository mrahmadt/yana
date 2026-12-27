import ExpoModulesCore
import WidgetKit

public final class WidgetModule: Module {
  public func definition() -> ModuleDefinition {
    Name("Widget")

    Function("reload") { WidgetCenter.shared.reloadAllTimelines() }
  }
}
