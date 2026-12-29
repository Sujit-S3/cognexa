package com.suryasujit.cognexa;
import java.net.URI;
public final class RouteRules {
 public static boolean allowed(String link){try{URI u=URI.create(link);return "https".equals(u.getScheme())&&"cognexa-avr0.onrender.com".equals(u.getHost())&&u.getPort()==-1&&u.getUserInfo()==null&&u.getFragment()==null&&u.getQuery()==null&&java.util.Set.of("/catalog","/auth/login","/dashboard","/instructor","/").contains(u.getPath());}catch(Exception e){return false;}}
}
