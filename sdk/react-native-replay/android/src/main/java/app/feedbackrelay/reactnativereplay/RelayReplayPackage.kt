package app.feedbackrelay.reactnativereplay

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class RelayReplayPackage : BaseReactPackage() {
    override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
        if (name == RelayReplayModule.NAME) RelayReplayModule(reactContext) else null
    override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
        mapOf(RelayReplayModule.NAME to ReactModuleInfo(
            RelayReplayModule.NAME, RelayReplayModule::class.java.name, false, false, false, true,
        ))
    }
}
