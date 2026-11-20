# Keep kotlinx.serialization models used for Mobilibus API
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.SerializationKt
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.timebus.df.**$$serializer { *; }
-keepclassmembers class com.timebus.df.** {
    *** Companion;
}
