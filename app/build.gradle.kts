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
val deepSeekKeysFromBuild = (1..16)
    .mapNotNull { i ->
        env.filterKeys {
            it.equals("DeepSeek$i", ignoreCase = true) ||
                it.equals("DEEPSEEK_API_KEY_$i", ignoreCase = true)
        }.values.firstOrNull()
    }
    .filter { it.isNotBlank() }
    .joinToString(",")
val exaKeyFromBuild = env.entries.firstOrNull {
    it.key.equals("EXA_API_KEY", ignoreCase = true) || it.key.equals("Exa", ignoreCase = true)
}?.value?.trim().orEmpty()

fun String.asBuildConfigString(): String = "\"" + replace("\\", "\\\\").replace("\"", "\\\"") + "\""

android {
    namespace = "com.testhelper.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.testhelper.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 3
        versionName = "1.2"

        buildConfigField("String", "KEYS_FROM_BUILD", deepSeekKeysFromBuild.asBuildConfigString())
        buildConfigField("String", "SEARCH_KEY_FROM_BUILD", exaKeyFromBuild.asBuildConfigString())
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
            "String", "MODEL_API_BASE_URL",
            (env["DEEPSEEK_BASE_URL"] ?: "").asBuildConfigString()
        )
        buildConfigField(
            "String", "MODEL_NAME",
            (env["DEEPSEEK_MODEL"] ?: "").asBuildConfigString()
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
        buildConfigField(
            "String", "VAAYA_API_KEY",
            (env["VAAYA_API_KEY"] ?: "").asBuildConfigString()
        )
        buildConfigField(
            "String", "PACKET_API_KEY",
            (env["PACKET_API_KEY"] ?: "").asBuildConfigString()
        )
        buildConfigField(
            "String", "KADO_API_KEY",
            (env["KADO_API_KEY"] ?: "").asBuildConfigString()
        )
    }

    buildTypes {
        // Public download build: no filming section / scripted presets,
        // signed with the debug key so it installs by sideloading.
        create("public") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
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
