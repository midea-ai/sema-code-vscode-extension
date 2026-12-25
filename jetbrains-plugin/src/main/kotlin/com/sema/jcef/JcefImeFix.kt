package com.sema.jcef

import com.intellij.ide.IdeEventQueue
import com.intellij.openapi.Disposable
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.util.Disposer
import com.intellij.ui.jcef.JBCefBrowser
import java.awt.AWTEvent
import java.awt.Component
import java.awt.KeyboardFocusManager
import java.awt.event.FocusEvent
import java.awt.event.InputMethodEvent
import java.awt.event.KeyEvent
import javax.swing.SwingUtilities

/**
 * 兜底 JCEF OSR 下取消 IME 合成（如 macOS 中文拼音按 Esc 或删空拼音）时的残留问题：
 * macOS 取消合成时通过 AWT 派发空的 InputMethodEvent（committed=0、text 为空），
 * 不会给 Chromium 派发 Escape keydown，且部分 JBR/JCEF 版本未调用 CEF 的 ImeCancelComposition，
 * 导致 contentEditable 里残留带下划线的预编辑拼音。
 * 此处仅观测事件（绝不消费），在合成被取消时尝试调用原生 imeCancelComposition 并通知页面清理。
 */
object JcefImeFix {
    private val log = logger<JcefImeFix>()

    fun install(browser: JBCefBrowser, parent: Disposable) {
        val component = browser.component
        var composing = false
        var disposed = false
        Disposer.register(parent) { disposed = true }

        IdeEventQueue.getInstance().addDispatcher(IdeEventQueue.EventDispatcher { e ->
            if (disposed) return@EventDispatcher false
            if (!isInBrowser(e, component)) return@EventDispatcher false

            when (e) {
                is FocusEvent -> {
                    if (e.id == FocusEvent.FOCUS_LOST) {
                        composing = false
                    }
                }
                is InputMethodEvent -> {
                    if (e.id == InputMethodEvent.INPUT_METHOD_TEXT_CHANGED) {
                        val text = e.text
                        val committed = e.committedCharacterCount
                        val total = if (text != null) text.endIndex - text.beginIndex else 0
                        val remaining = (total - committed).coerceAtLeast(0)
                        if (remaining > 0) {
                            composing = true
                        } else if (composing) {
                            composing = false
                            if (committed == 0) {
                                scheduleCancel(browser, nativeCancel = true) { disposed }
                            }
                        }
                    }
                }
                is KeyEvent -> {
                    if (e.id == KeyEvent.KEY_PRESSED && e.keyCode == KeyEvent.VK_ESCAPE) {
                        val wasComposing = composing
                        composing = false
                        // 若 Java 侧已知处于合成态则同步尝试原生取消；否则仅通知页面按自身 composing 态兜底判定
                        scheduleCancel(browser, nativeCancel = wasComposing) { disposed }
                    }
                }
            }
            false
        }, parent)
    }

    private fun isInBrowser(e: AWTEvent, component: Component): Boolean {
        val src = e.source as? Component
        if (src != null && SwingUtilities.isDescendingFrom(src, component)) return true
        val focusOwner = KeyboardFocusManager.getCurrentKeyboardFocusManager().focusOwner
        return focusOwner != null && SwingUtilities.isDescendingFrom(focusOwner, component)
    }

    private fun scheduleCancel(browser: JBCefBrowser, nativeCancel: Boolean, isDisposed: () -> Boolean) {
        SwingUtilities.invokeLater {
            if (isDisposed()) return@invokeLater
            if (nativeCancel) {
                cancelNativeComposition(browser)
            }
            val js = "window.__semaJbImeCancel && window.__semaJbImeCancel();"
            runCatching { browser.cefBrowser.executeJavaScript(js, browser.cefBrowser.url, 0) }
                .onFailure { log.warn("[sema][ime] 通知页面清理 IME 合成态失败", it) }
        }
    }

    private fun cancelNativeComposition(browser: JBCefBrowser) {
        runCatching {
            val cef = browser.cefBrowser
            val method = cef.javaClass.methods.firstOrNull {
                it.name == "imeCancelComposition" && it.parameterCount == 0
            } ?: generateSequence<Class<*>>(cef.javaClass) { it.superclass }
                .flatMap { it.declaredMethods.asSequence() }
                .firstOrNull { it.name == "imeCancelComposition" && it.parameterCount == 0 }
            if (method != null) {
                method.isAccessible = true
                method.invoke(cef)
            }
        }
    }
}
