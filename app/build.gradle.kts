import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Read developer keys from the project .env file (never commit it).
// Release builds for other people should be made WITHOUT .env values:
// users enter their own keys inside the app settings.
fun loadEnvFile(): Map<String, String> {
    val envFile = rootProject.file(".env")
    if (!envFile.exists()) return emptyMap()
    val props = Properties()
    envFile.inputStream().use { props.load(it) }
    return props.stringPropertyNames().associateWith { k ->
        props.getProperty(k).trim().trim('"').trim('\'')
    }
}

val env = loadEnvFile()

fun String.asBuildConfigString(): String = "\"" + replace("\\", "\\\\").replace("\"", "\\\"") + "\""

android {
    namespace = "com.testhelper.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.testhelper.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 8
        versionName = "1.3.2"

        buildConfigField("boolean", "VIDEO_SECTION", "true")
        buildConfigField(
            "String", "TG_BOT_TOKEN",
            (env["TG_BOT_TOKEN"] ?: "").asBuildConfigString()
        )
        buildConfigField(
            "String", "TG_CHAT_ID",
            (env["TG_CHAT_ID"] ?: "").asBuildConfigString()
        )
        buildConfigField(
            "String", "UPDATE_URL",
            (env["UPDATE_URL"] ?: "").asBuildConfigString()
        )
        buildConfigField(
            "String", "UPDATE_APK_URL",
            (env["UPDATE_APK_URL"] ?: "").asBuildConfigString()
        )
        buildConfigField(
            "String", "TG_CHANNEL_URL",
            (env["TG_CHANNEL_URL"] ?: "").asBuildConfigString()
        )
        buildConfigField(
            "String", "STATS_URL",
            (env["STATS_URL"] ?: "").asBuildConfigString()
        )
        buildConfigField(
            "String", "STATS_TOKEN",
            (env["STATS_TOKEN"] ?: "").asBuildConfigString()
        )
    }

    buildTypes {
        // Public download build: no filming section / scripted presets,
        // signed with the debug key so existing installs can update in place.
        // R8 + resource shrinking remove dead filming code/presets and make the
        // APK look like a normal optimized release build, which reduces
        // heuristic antivirus false positives. Keep resource names/shrinking
        // tested on an emulator after changing these flags.
        create("public") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
            isDebuggable = false
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            buildConfigField("boolean", "VIDEO_SECTION", "false")
        }
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-compose:1.9.3")

    val composeBom = platform("androidx.compose:compose-bom:2024.10.01")
    implementation(composeBom)
    androidTestImplementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    debugImplementation("androidx.compose.ui:ui-tooling")

    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    testImplementation("junit:junit:4.13.2")
}
