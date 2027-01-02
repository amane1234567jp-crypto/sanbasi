// iPhone の 電話のような 着信（2027-01-02 あまねさん「電話のようになるシステム」。ビデオ通話リバーシの RvCallCenter を 3人向けに 小さくしたもの）
// ・PushKit の VoIP 通知で 起こされたら、すぐ CallKit に「着信」を 知らせる（Apple の きまり：毎回 かならず）
// ・応答 → つなぐ URL を おぼえて アプリへ（ロック中なら 電話の画面の アプリボタンから）
// ・拒否 → 中継に「いまは むり」（decline）を ここから 直接 送る（アプリの 画面が 動いていなくても）
// ・45秒 出なければ 終わり。鳴っているあいだ 3秒ごとに 中継へ「まだ よばれているか」（ringcheck）。よんだ人が やめたら すぐ 止める
import Foundation
import UIKit
import PushKit
import CallKit
import AVFoundation

final class SbCallCenter: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
  static let shared = SbCallCenter()

  private let provider: CXProvider
  private let controller = CXCallController()
  private var registry: PKPushRegistry?
  private var timer: Timer?
  private var poll: Timer?
  private var pollTask: UIBackgroundTaskIdentifier = .invalid

  private var callId: UUID?
  private var callFrom = ""
  private var callName = ""
  private var callUrl = ""
  private var answered = false

  weak var module: SbCallModule?
  private let defaults = UserDefaults.standard

  override init() {
    let cfg = CXProviderConfiguration()
    cfg.supportsVideo = true
    cfg.maximumCallGroups = 1
    cfg.maximumCallsPerCallGroup = 1
    cfg.supportedHandleTypes = [.generic]
    cfg.includesCallsInRecents = true
    provider = CXProvider(configuration: cfg)
    super.init()
    provider.setDelegate(self, queue: nil)
  }

  func start() {
    if registry != nil { return }
    let r = PKPushRegistry(queue: .main)
    r.delegate = self
    r.desiredPushTypes = [.voIP]
    registry = r
  }

  var token: String { defaults.string(forKey: "sbVoipToken") ?? "" }

  // MARK: PushKit

  func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
    let hex = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
    defaults.set(hex, forKey: "sbVoipToken")
    module?.sendEvent("onToken", ["voip": hex])
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    defaults.removeObject(forKey: "sbVoipToken")
  }

  func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
    let d = payload.dictionaryPayload
    let name = (d["name"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "あいて"
    let from = d["from"] as? String ?? ""
    let url = d["url"] as? String ?? ""
    let at = (d["at"] as? Double) ?? Double(d["at"] as? Int ?? 0)

    if let old = callId { provider.reportCall(with: old, endedAt: nil, reason: .remoteEnded); clear() }

    let uuid = UUID()
    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: name)
    update.localizedCallerName = "\(name)（サンバーシしよう！）"
    update.hasVideo = true
    update.supportsHolding = false
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false

    provider.reportNewIncomingCall(with: uuid, update: update) { [weak self] error in
      DispatchQueue.main.async {
        guard let self = self else { completion(); return }
        if let error = error {
          // 集中モード（おやすみモード）で iOS が 着信を 止めた（3）：よんだ側に 知らせる
          if (error as NSError).code == 3, !from.isEmpty { self.sendOp("note", to: from, extra: ["note": "focusblock"]) }
        } else {
          self.callId = uuid; self.callFrom = from; self.callName = name; self.callUrl = url; self.answered = false
          // 古い よびだし（届くのが おくれた）は すぐ 終える。ふつうは 45秒で 終える
          let late = at > 0 && Date().timeIntervalSince1970 * 1000 - at > 60000
          self.timer?.invalidate()
          self.timer = Timer.scheduledTimer(withTimeInterval: late ? 0.5 : 45, repeats: false) { [weak self] _ in
            guard let self = self, self.callId == uuid, !self.answered else { return }
            self.provider.reportCall(with: uuid, endedAt: nil, reason: .unanswered)
            self.clear()
          }
          if !late { self.startPoll(uuid) }
        }
        completion()
      }
    }
  }

  // MARK: CallKit

  func providerDidReset(_ provider: CXProvider) { clear() }

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    guard action.callUUID == callId else { action.fail(); return }
    timer?.invalidate()
    stopPoll()
    answered = true
    if !callFrom.isEmpty { sendOp("answered", to: callFrom) }
    defaults.set(callUrl, forKey: "sbAnswerUrl")
    defaults.set(Date().timeIntervalSince1970, forKey: "sbAnswerAt")
    action.fulfill()
    module?.sendEvent("onAnswer", ["url": callUrl])
    // 画面が ひらいているなら 電話の画面は すぐ 閉じて アプリへ。ロック中は「ロックを はずして アプリを ひらいてね」
    let name = callName
    let answeredId = action.callUUID
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
      if UIApplication.shared.applicationState == .active { self.endCurrent(); return }
      guard let id = self.callId else { return }
      let up = CXCallUpdate()
      up.localizedCallerName = (name.isEmpty ? "" : name + "：") + "ロックを はずして アプリを ひらいてね"
      self.provider.reportCall(with: id, updated: up)
    }
    // 出たのに アプリを ひらかないまま：90秒で 電話の 表示を 終える（あとから ひらけば 10分までは つながる）
    DispatchQueue.main.asyncAfter(deadline: .now() + 90) {
      guard self.callId == answeredId, self.answered else { return }
      self.endCurrent()
    }
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    timer?.invalidate()
    if action.callUUID == callId && !answered && !callFrom.isEmpty { sendOp("decline", to: callFrom) }
    if action.callUUID == callId { clear() }
    action.fulfill()
  }

  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {}
  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {}

  func appBecameActive() {
    if answered, callId != nil { endCurrent() }
  }

  func endCurrent() {
    guard let id = callId else { return }
    controller.request(CXTransaction(action: CXEndCallAction(call: id))) { [weak self] error in
      if error != nil { self?.provider.reportCall(with: id, endedAt: nil, reason: .remoteEnded); self?.clear() }
    }
  }

  // 応答した URL を 1回だけ 受けとる（10分以内）
  func takeAnswer() -> String {
    let url = defaults.string(forKey: "sbAnswerUrl") ?? ""
    let at = defaults.double(forKey: "sbAnswerAt")
    defaults.removeObject(forKey: "sbAnswerUrl")
    if url.isEmpty || Date().timeIntervalSince1970 - at > 600 { return "" }
    return url
  }

  private func clear() {
    timer?.invalidate(); timer = nil
    stopPoll()
    callId = nil; callFrom = ""; callName = ""; callUrl = ""; answered = false
  }

  // MARK: よんだ人が やめたか（3秒ごと）

  private func startPoll(_ uuid: UUID) {
    stopPoll()
    guard !callFrom.isEmpty else { return }
    pollTask = UIApplication.shared.beginBackgroundTask { [weak self] in self?.stopPoll() }
    poll = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in self?.checkRing(uuid) }
  }

  private func stopPoll() {
    poll?.invalidate(); poll = nil
    if pollTask != .invalid { UIApplication.shared.endBackgroundTask(pollTask); pollTask = .invalid }
  }

  private func checkRing(_ uuid: UUID) {
    guard callId == uuid, !answered, !callFrom.isEmpty,
          let id = defaults.string(forKey: "sbId"), let secret = defaults.string(forKey: "sbSecret"),
          let api = defaults.string(forKey: "sbApi"), let u = URL(string: api) else { return }
    var req = URLRequest(url: u)
    req.httpMethod = "POST"
    req.timeoutInterval = 5
    req.setValue("application/json", forHTTPHeaderField: "content-type")
    req.httpBody = try? JSONSerialization.data(withJSONObject: ["op": "ringcheck", "id": id, "secret": secret, "from": callFrom])
    URLSession.shared.dataTask(with: req) { [weak self] data, _, _ in
      // わからないとき（通信が だめ）は 鳴らしつづける
      guard let data = data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let live = j["live"] as? Bool, !live else { return }
      DispatchQueue.main.async {
        guard let self = self, self.callId == uuid, !self.answered else { return }
        self.provider.reportCall(with: uuid, endedAt: nil, reason: .remoteEnded)
        self.clear()
      }
    }.resume()
  }

  // MARK: 中継へ

  func setCred(id: String, secret: String, api: String) {
    defaults.set(id, forKey: "sbId"); defaults.set(secret, forKey: "sbSecret"); defaults.set(api, forKey: "sbApi")
  }

  func sendOp(_ op: String, to: String, extra: [String: String] = [:]) {
    guard let id = defaults.string(forKey: "sbId"), let secret = defaults.string(forKey: "sbSecret"),
          let api = defaults.string(forKey: "sbApi"), let u = URL(string: api) else { return }
    var req = URLRequest(url: u)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "content-type")
    var body: [String: String] = ["op": op, "id": id, "secret": secret, "to": to]
    for (k, v) in extra { body[k] = v }
    req.httpBody = try? JSONSerialization.data(withJSONObject: body)
    var bg: UIBackgroundTaskIdentifier = .invalid
    bg = UIApplication.shared.beginBackgroundTask { UIApplication.shared.endBackgroundTask(bg) }
    URLSession.shared.dataTask(with: req) { _, _, _ in
      DispatchQueue.main.async { if bg != .invalid { UIApplication.shared.endBackgroundTask(bg) } }
    }.resume()
  }
}
