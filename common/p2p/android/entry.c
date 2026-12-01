//go:build android

#include <jni.h>
#include <stdlib.h>
#include "_cgo_export.h"
JNIEXPORT jlong JNICALL Java_com_limelight_poca_DirectPath_nativeNew(JNIEnv *env,jclass cls){return pocaNew();}
JNIEXPORT void JNICALL Java_com_limelight_poca_DirectPath_nativeClose(JNIEnv *env,jclass cls,jlong id){pocaClose(id);}
JNIEXPORT jstring JNICALL Java_com_limelight_poca_DirectPath_nativeStart(JNIEnv *env,jclass cls,jlong id,jlong sid,jint base,jlong exp,jstring host,jstring grant){
 const char *s=(*env)->GetStringUTFChars(env,host,NULL); if(!s)return NULL;
 const char *g=(*env)->GetStringUTFChars(env,grant,NULL);if(!g){(*env)->ReleaseStringUTFChars(env,host,s);return NULL;}
 char *out=pocaStart(id,sid,base,exp,(char*)s,(char*)g);
 (*env)->ReleaseStringUTFChars(env,grant,g);(*env)->ReleaseStringUTFChars(env,host,s);
 jstring result=(*env)->NewStringUTF(env,out);free(out);return result;
}
