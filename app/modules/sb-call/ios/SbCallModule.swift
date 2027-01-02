import ExpoModulesCore
import UIKit

public class SbCallModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SbCall")
    Events("onToken", "onAnswer")

    OnCreate {
      SbCallCenter.shared.module = self
      SbCallCenter.shared.start()
    }
    // VoIP の 宛先（まだ なければ ""。とれたら onToken）
    Function("voipToken") { () -> String in
      return SbCallCenter.shared.token
    }
    // 中継に「いまは むり」「まだ よばれているか」を 送るための 名乗り
    Function("setCred") { (id: String, secret: String, api: String) in
      SbCallCenter.shared.setCred(id: id, secret: secret, api: api)
    }
    // 応答した よびだしの URL（1回だけ）
    Function("takeAnswer") { () -> String in
      return SbCallCenter.shared.takeAnswer()
    }
    // テレビ電話に つながったら 電話の画面を 閉じる
    Function("endCall") {
      DispatchQueue.main.async { SbCallCenter.shared.endCurrent() }
    }
  }
}
