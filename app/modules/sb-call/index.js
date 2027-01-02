// iPhone の 電話のような 着信（2027-01-02）。Android・古いビルド（モジュールなし）では null
import { requireOptionalNativeModule } from "expo-modules-core";
export default requireOptionalNativeModule("SbCall");
