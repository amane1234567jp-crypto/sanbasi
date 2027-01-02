import ExpoModulesCore
import UIKit

// アプリが 起きた すぐあとに PushKit を はじめる（VoIP 通知で 裏で 起こされたときも、画面の 準備を 待たずに）
public class SbCallAppDelegate: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    SbCallCenter.shared.start()
    return true
  }
  public func applicationDidBecomeActive(_ application: UIApplication) {
    SbCallCenter.shared.appBecameActive()
  }
}
