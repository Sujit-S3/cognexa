package com.suryasujit.cognexa;
import org.junit.Test;import static org.junit.Assert.*;
public class CompanionTest {
 @Test public void notes(){assertEquals(0,NoteRules.wordCount("  "));assertEquals(3,NoteRules.wordCount("one\n two  three"));}
 @Test public void links(){assertTrue(RouteRules.allowed("https://cognexa-avr0.onrender.com/catalog"));assertFalse(RouteRules.allowed("http://cognexa-avr0.onrender.com/catalog"));assertFalse(RouteRules.allowed("https://cognexa-avr0.onrender.com.evil.invalid/"));assertFalse(RouteRules.allowed("https://evil.invalid@cognexa-avr0.onrender.com/"));assertFalse(RouteRules.allowed("https://cognexa-avr0.onrender.com:444/"));assertFalse(RouteRules.allowed("https://cognexa-avr0.onrender.com/?token=abc"));assertFalse(RouteRules.allowed("javascript:alert(1)"));}
}
