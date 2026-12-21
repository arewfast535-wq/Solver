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

// Sideload signing credentials live in a local, gitignored keystore.properties:
//   storeFile=keystore/solver-legacy.jks
//   storePassword=...
//   keyAlias=androiddebugkey
//   keyPassword=...
// Public and release builds use the exact legacy certificate of the already
// shipped 2.1.4 APK so existing installs can update in place (and because that
// certificate already passed Play Protect checks that flagged a brand-new
// release key). Without the file APKs stay unsigned instead of silently
// falling back to Gradle's per-machine debug keystore.
val keystorePropsFile = rootProject.file("keystore.properties")
val keystoreProps = Properties().apply {
    if (keystorePropsFile.exists()) keystorePropsFile.inputStream().use { load(it) }
}
val releaseStoreFile = keystoreProps.getProperty("storeFile")?.trim().orEmpty()
val releaseStorePassword = keystoreProps.getProperty("storePassword")?.trim().orEmpty()
val releaseKeyAlias = keystoreProps.getProperty("keyAlias")?.trim().orEmpty()
val releaseKeyPassword = keystoreProps.getProperty("keyPassword")?.trim().orEmpty()
val hasReleaseSigning = releaseStoreFile.isNotBlank() &&
    releaseStorePassword.isNotBlank() &&
    releaseKeyAlias.isNotBlank() &&
    releaseKeyPassword.isNotBlank() &&
    rootProject.file(releaseStoreFile).isFile
if (!hasReleaseSigning) {
    logger.warn("keystore.properties is missing or incomplete: public/release APKs will be unsigned (never debug-signed).")
}

fun String.asBuildConfigString(): String = "\"" + replace("\\", "\\\\").replace("\"", "\\\"") + "\""

android {
    namespace = "com.testhelper.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.testhelper.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 15
        versionName = "2.2.0"

        buildConfigField("boolean", "VIDEO_SECTION", "true")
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

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = rootProject.file(releaseStoreFile)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        // Source for the distributed public build. Signed with the configured
        // legacy/sideload certificate when keystore.properties is present.
        release {
            signingConfig = signingConfigs.findByName("release")
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        // Public download build: no filming section / scripted presets,
        // signed with the stable sideload certificate, R8 minified +
        // resource-shrunk like a standard optimized Android release (no custom
        // obfuscator). Keep the resulting APK smoke-tested after changing these
        // flags.
        create("public") {
            initWith(getByName("release"))
            isDebuggable = false
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            buildConfigField("boolean", "VIDEO_SECTION", "false")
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
    testImplementation("org.json:json:20240303")
}
