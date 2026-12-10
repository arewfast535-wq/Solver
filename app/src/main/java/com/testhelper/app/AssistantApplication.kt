package com.testhelper.app

import android.app.Application

class AssistantApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        SettingsStore.init(this)
        Telemetry.trackLaunch(this)
    }
}
