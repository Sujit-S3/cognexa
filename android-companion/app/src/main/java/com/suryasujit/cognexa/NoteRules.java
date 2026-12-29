package com.suryasujit.cognexa;
public final class NoteRules {public static int wordCount(String value){if(value==null||value.trim().isEmpty())return 0;return value.trim().split("\\s+").length;}}
