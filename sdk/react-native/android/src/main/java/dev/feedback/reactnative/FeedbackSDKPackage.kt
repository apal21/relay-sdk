package dev.feedback.reactnative

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class FeedbackSDKPackage : BaseReactPackage() {
    override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
        if (name == FeedbackSDKModule.NAME) FeedbackSDKModule(reactContext) else null

    override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
        mapOf(FeedbackSDKModule.NAME to ReactModuleInfo(
            FeedbackSDKModule.NAME, FeedbackSDKModule::class.java.name, false, false, false, true,
        ))
    }
}
