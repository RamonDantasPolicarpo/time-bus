import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

val localProperties = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.exists()) {
        file.inputStream().use { load(it) }
    }
}

fun resolveConfig(key: String): String =
    System.getenv(key)?.trim()?.takeIf { it.isNotEmpty() }
        ?: (project.findProperty(key) as? String)?.trim()?.takeIf { it.isNotEmpty() }
        ?: localProperties.getProperty(key)?.trim()?.takeIf { it.isNotEmpty() }
        ?: ""

fun escapeBuildConfigString(value: String): String =
    value.replace("\\", "\\\\").replace("\"", "\\\"")

val releaseKeystorePath = resolveConfig("ANDROID_KEYSTORE_PATH")
    .ifEmpty {
        rootProject.file("keystore.jks").takeIf { it.exists() }?.absolutePath ?: ""
    }
val releaseKeystorePassword = resolveConfig("ANDROID_KEYSTORE_PASSWORD")
val releaseKeyAlias = resolveConfig("ANDROID_KEY_ALIAS")
val releaseKeyPassword = resolveConfig("ANDROID_KEY_PASSWORD")

val hasReleaseSigning = releaseKeystorePath.isNotEmpty() &&
    rootProject.file(releaseKeystorePath).exists() &&
    releaseKeystorePassword.isNotEmpty() &&
    releaseKeyAlias.isNotEmpty() &&
    releaseKeyPassword.isNotEmpty()

val resolvedVersionName = resolveConfig("APP_VERSION_NAME").ifEmpty { "0.1.0" }
val resolvedVersionCode = resolveConfig("APP_VERSION_CODE").toIntOrNull() ?: 1

android {
    namespace = "com.timebus.df"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.timebus.df"
        minSdk = 26
        targetSdk = 35
        versionCode = resolvedVersionCode
        versionName = resolvedVersionName

        buildConfigField(
            "String",
            "CLOUD_BASE_URL",
            "\"${escapeBuildConfigString(resolveConfig("CLOUD_BASE_URL"))}\""
        )
        buildConfigField(
            "String",
            "CLOUD_APP_KEY",
            "\"${escapeBuildConfigString(resolveConfig("CLOUD_APP_KEY"))}\""
        )
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = rootProject.file(releaseKeystorePath)
                storePassword = releaseKeystorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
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
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.ui)
    implementation(libs.androidx.ui.graphics)
    implementation(libs.androidx.ui.tooling.preview)
    implementation(libs.androidx.material3)
    implementation(libs.androidx.work.runtime.ktx)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
}
