;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.data.ai-settings-test
  "AI settings: daemon replies, the daemon's own answers in the chat, the
  result of testing the Claude command and the Antigravity engine."
  (:require
   ["react-dom/server" :as rds]
   [app.main.data.ai.chat :as chat]
   [app.main.data.ai.client :as client]
   [app.main.data.ai.protocol :as proto]
   [app.main.data.ai.settings :as settings]
   [app.main.ui.hooks :as hooks]
   [app.main.ui.settings.ai :as page]
   [app.main.ui.workspace.ai.build.events :as build]
   [app.main.ui.workspace.ai.design-md.state :as design-md]
   [app.main.ui.workspace.ai.permission-mode :as mode]
   [app.main.ui.workspace.ai.qa.events :as qa]
   [cljs.test :as t :include-macros true]
   [cuerdas.core :as str]
   [potok.v2.core :as ptk]
   [rumext.v2 :as mf]))

(defn- json
  [data]
  (js/JSON.stringify (clj->js data)))

(defn- settings-of
  [state]
  (get-in state [:penforge :settings]))

(def ^:private loaded
  (settings/apply-message {} {:type "settings"
                              :scope "machine"
                              :permission-mode "manual"
                              :claude-command "claude"}))

(defn- update-state
  [state event]
  (ptk/update event state))

;; --- Protocol

(t/deftest requests-follow-the-protocol
  (doseq [message [(proto/settings-get)
                   (proto/settings-set {:permission-mode :auto})
                   (proto/settings-set {:claude-command "claude-local"})
                   (proto/settings-set {:engine :agy})
                   (proto/settings-set {:agy-command "agy" :agy-model ""})
                   (proto/settings-test "claude")
                   (proto/settings-agy-check "agy")]]
    (t/is (proto/valid-client-message? message))
    (t/is (proto/dialog-rid? (:rid message)) "its errors stay out of the chat"))
  (t/is (= {"type" "settings.set" "permissionMode" "auto"}
           (-> (proto/settings-set {:permission-mode :auto})
               (proto/encode)
               (js/JSON.parse)
               (js->clj)
               (dissoc "rid")))))

(t/deftest daemon-messages-are-decoded
  (t/is (= {:type "settings" :scope "session" :permission-mode "auto"}
           (proto/decode (json {:type "settings" :scope "session" :permissionMode "auto"}))))
  (t/is (some? (proto/decode (json {:type "settings.tested" :rid "r" :claudeCommand "claude"
                                    :found false :problem "not-found"}))))
  (t/is (= {:type "settings.agy.checked" :rid "r" :agy-command "agy" :found true :version "1.5.28"
            :models [{:id "gemini-4-neon-low" :label "Gemini 4 Neon (Low)"}]}
           (proto/decode (json {:type "settings.agy.checked" :rid "r" :agyCommand "agy" :found true
                                :version "1.5.28"
                                :models [{:id "gemini-4-neon-low" :label "Gemini 4 Neon (Low)"}]}))))
  (t/is (= {:type "settings" :scope "machine" :permission-mode "manual" :engine "agy"
            :agy-command "agy" :agy-model ""}
           (proto/decode (json {:type "settings" :scope "machine" :permissionMode "manual" :engine "agy"
                                :agyCommand "agy" :agyModel ""}))))
  (t/is (= {:type "permission.answered" :request-id "p1" :allow true :auto true}
           (proto/decode (json {:type "permission.answered" :requestId "p1" :allow true :auto true})))))

;; --- Settings

(def ^:private hidden-engine
  {:claude-command nil :engine nil :agy-command nil :agy-model nil})

(t/deftest settings-fill-the-state
  (t/is (= (merge hidden-engine {:scope :machine :permission-mode :manual :claude-command "claude"})
           (settings-of loaded)))
  (t/is (= (merge hidden-engine {:scope :session :permission-mode :auto})
           (-> (settings/apply-message loaded {:type "settings" :scope "session" :permission-mode "auto"})
               (settings-of)))
        "a daemon that hides the command clears it"))

(t/deftest engine-settings-fill-the-state
  (t/is (= {:engine :agy :agy-command "/opt/agy" :agy-model "gemini-4-neon-low"}
           (-> (settings/apply-message loaded {:type "settings" :scope "machine" :permission-mode "manual"
                                               :claude-command "claude" :engine "agy"
                                               :agy-command "/opt/agy" :agy-model "gemini-4-neon-low"})
               (settings-of)
               (select-keys [:engine :agy-command :agy-model])))))

(t/deftest switching-the-engine-saves-it
  (let [sent (atom nil)]
    (with-redefs [client/send! (fn [message] (reset! sent message) true)]
      (let [state (update-state loaded (settings/set-engine :agy))]
        (t/is (= :pending (get-in (settings-of state) [:save :status])))
        (t/is (= "agy" (:engine @sent))))
      (update-state loaded (settings/save-agy-settings "/opt/agy" ""))
      (t/is (= {:agy-command "/opt/agy" :agy-model ""} (select-keys @sent [:agy-command :agy-model]))
            "an empty model goes to the daemon, which leaves the model to agy"))))

(t/deftest checking-agy-lists-its-models
  (with-redefs [client/send! (constantly true)]
    (let [state   (update-state loaded (settings/check-agy-command "agy"))
          rid     (get-in (settings-of state) [:agy-check :rid])
          models  [{:id "gemini-4-neon-low" :label "Gemini 4 Neon (Low)"}]
          checked {:type "settings.agy.checked" :rid rid :agy-command "agy" :found true
                   :version "1.5.28" :models models}
          result  (:agy-check (settings-of (settings/apply-message state checked)))]
      (t/is (= :pending (get-in (settings-of state) [:agy-check :status])))
      (t/is (= {:status :done :agy-command "agy" :found true :version "1.5.28" :models models} result))
      (t/is (= :success (:level (page/agy-check-result result))))
      (t/is (= state (settings/apply-message state (assoc checked :rid "older"))))
      (t/is (= {:status :failed :rid rid :error {:code "bad-request" :reason "agy-command"}}
               (-> (settings/apply-message state {:type "error" :rid rid :code "bad-request"
                                                  :reason "agy-command" :message "x"})
                   settings-of
                   :agy-check)))
      (t/is (nil? (-> (update-state state (settings/clear-results)) settings-of :agy-check)))))
  (t/is (nil? (page/agy-check-result nil)))
  (t/is (= :error (:level (page/agy-check-result {:status :done :found false :agy-command "agy"
                                                  :problem "not-found"}))))
  (t/is (= :error (:level (page/agy-check-result {:status :done :found true :agy-command "agy"
                                                  :problem "failed"})))))

(t/deftest the-model-list-keeps-the-saved-model
  (let [models [{:id "gemini-4-neon-low" :label "Gemini 4 Neon (Low)"}]]
    (t/is (= [page/default-model-option "gemini-4-neon-low"]
             (mapv :id (page/model-options "" models))))
    (t/is (= [page/default-model-option "gemini-4-neon-low"]
             (mapv :id (page/model-options "gemini-4-neon-low" models))))
    (t/is (= [page/default-model-option "claude-opus-5-5-high" "gemini-4-neon-low"]
             (mapv :id (page/model-options "claude-opus-5-5-high" models)))
          "a model the last check did not list stays selectable")
    (t/is (= [page/default-model-option] (mapv :id (page/model-options "" nil))))))

(t/deftest saving-waits-for-its-own-reply
  (with-redefs [client/send! (constantly true)]
    (let [state (update-state loaded (settings/save-claude-command "claude-local"))
          rid   (get-in (settings-of state) [:save :rid])
          reply {:type "settings" :scope "machine" :permission-mode "manual" :claude-command "claude-local"}]
      (t/is (= :pending (get-in (settings-of state) [:save :status])))
      (t/is (= :pending (-> (settings/apply-message state reply) settings-of :save :status))
            "another tab's change is not the reply")
      (t/is (= {:status :saved}
               (-> (settings/apply-message state (assoc reply :rid rid)) settings-of :save)))
      (t/is (= {:status :failed :rid rid :error {:code "bad-request" :reason "claude-command"}}
               (-> (settings/apply-message state {:type "error" :rid rid :code "bad-request"
                                                  :reason "claude-command" :message "x"})
                   settings-of
                   :save)))
      (t/is (= state (settings/apply-message state {:type "error" :rid "other" :code "busy" :message "x"})))
      (t/is (nil? (-> (update-state state (settings/clear-results)) settings-of :save))))))

(t/deftest saving-fails-without-the-daemon
  (with-redefs [client/send! (constantly false)]
    (t/is (= {:status :failed :error {:code "not-connected"}}
             (-> (update-state loaded (settings/save-claude-command "x")) settings-of :save)))
    (t/is (= {:status :failed :error {:code "not-connected"}}
             (-> (update-state loaded (settings/check-claude-command "x")) settings-of :test)))))

(t/deftest testing-a-command-reports-what-was-found
  (with-redefs [client/send! (constantly true)]
    (let [state  (update-state loaded (settings/check-claude-command "claude-local"))
          rid    (get-in (settings-of state) [:test :rid])
          tested {:type "settings.tested" :rid rid :claude-command "claude-local" :found true
                  :kind "alias" :version "2.1.0"}
          result (:test (settings-of (settings/apply-message state tested)))]
      (t/is (= {:status :done :claude-command "claude-local" :found true :kind "alias" :version "2.1.0"}
               result))
      (t/is (= :success (:level (page/test-result result))))
      (t/is (= state (settings/apply-message state (assoc tested :rid "older"))))))
  (t/is (nil? (page/test-result nil)))
  (t/is (nil? (page/test-result {:status :pending})))
  (doseq [problem ["not-found" "not-started" "timeout" "failed"]]
    (t/is (= :error (:level (page/test-result {:status :done :found (not= problem "not-found")
                                               :claude-command "x" :problem problem})))
          problem))
  (t/is (= :error (:level (page/test-result {:status :failed :error {:code "not-connected"}})))))

;; --- Answers of the daemon (mode auto)

(defn- chat-state
  [& messages]
  {:penforge {:chat (reduce chat/apply-message
                            (assoc chat/empty-chat :status :streaming)
                            messages)}})

(def ^:private permission
  {:type "permission.request" :request-id "p1" :title "Allow?" :description "npm install" :risk "medium"})

(t/deftest automatic-permissions-stay-in-the-timeline
  (let [state  (chat-state permission)
        answer (fn [allow]
                 (settings/apply-message state {:type "permission.answered" :request-id "p1"
                                                :allow allow :auto true}))
        entry  (fn [state] (first (get-in state [:penforge :chat :entries])))]
    (t/is (chat/waiting? (get-in state [:penforge :chat])))
    (t/is (= {:kind :permission :answer :allowed :auto true :description "npm install"}
             (select-keys (entry (answer true)) [:kind :answer :auto :description])))
    (t/is (= :denied (:answer (entry (answer false)))))
    (t/is (not (chat/waiting? (get-in (answer true) [:penforge :chat]))))
    (t/is (= {} (settings/apply-message {} {:type "permission.answered" :request-id "p1" :allow true}))
          "without a chat nothing happens")))

(t/deftest automatic-question-answers-stay-in-the-timeline
  (let [question {:type "workflow.event" :run-id "r1" :kind "question"
                  :payload {:question-id "q1" :text "Pick" :options [{:id "a" :label "A"}]}}
        answered {:type "workflow.event" :run-id "r1" :kind "answered"
                  :payload {:question-id "q1" :option-id "a" :auto true}}
        state    {:penforge {:chat (-> (assoc-in chat/empty-chat [:runs "r1"] {:run-id "r1" :status :running})
                                       (chat/apply-message question)
                                       (chat/apply-message answered))}}
        chat     (get-in (settings/apply-message state answered) [:penforge :chat])]
    (t/is (= {:kind :question :answer "a" :auto true}
             (select-keys (last (:entries chat)) [:kind :answer :auto])))
    (t/is (not (chat/waiting? chat)))))

(t/deftest panels-drop-a-question-the-daemon-answered
  (let [message {:type "workflow.event" :run-id "r1" :kind "answered"
                 :payload {:question-id "q1" :option-id "a" :auto true}}]
    (t/is (nil? (:question (qa/apply-run-message {:question {:question-id "q1"}} message))))
    (t/is (nil? (:question (build/apply-message {:question {:question-id "q1"}} message))))
    (t/is (nil? (get-in (design-md/apply-message {:op {:question {:question-id "q1"}}} "design-md-import" message)
                        [:op :question])))))

;; --- Engine on the settings page

(defn- render-page
  [state]
  (with-redefs [settings/ref:settings       (atom (settings-of state))
                settings/ref:connected      (atom true)
                ;; the model select's dropdown portal needs a DOM
                hooks/use-portal-container (fn ([] nil) ([_] nil))]
    (rds/renderToStaticMarkup (mf/element page/ai-page* #js {}))))

(t/deftest the-page-shows-the-form-of-the-engine-in-force
  (let [claude (-> loaded
                   (settings/apply-message {:type "settings" :scope "machine" :permission-mode "manual"
                                            :claude-command "claude" :engine "claude"
                                            :agy-command "agy" :agy-model ""}))
        agy    (settings/apply-message claude {:type "settings" :scope "machine" :permission-mode "manual"
                                               :claude-command "claude" :engine "agy"
                                               :agy-command "agy" :agy-model "gemini-4-neon-low"})]
    (t/is (str/includes? (render-page claude) "penforge-claude-command"))
    (t/is (not (str/includes? (render-page claude) "penforge-agy-command")))
    (t/is (str/includes? (render-page claude) "penforge-engine"))
    (t/is (str/includes? (render-page agy) "penforge-agy-command"))
    (t/is (str/includes? (render-page agy) "penforge-agy-model"))
    (t/is (not (str/includes? (render-page agy) "penforge-claude-command")))
    (t/is (not (str/includes? (render-page loaded) "penforge-engine"))
          "a daemon without engines shows the Claude command only")))

(t/deftest only-known-engines-are-sent
  (t/is (= :agy (page/parse-engine "agy")))
  (t/is (= :claude (page/parse-engine "claude")))
  (t/is (nil? (page/parse-engine "gpt"))))

;; --- Mode switch

(defn- render-switch
  [state]
  (with-redefs [settings/ref:settings  (atom (settings-of state))
                settings/ref:connected (atom (= :connected (get-in state [:penforge :connection :status])))]
    (rds/renderToStaticMarkup (mf/element mode/permission-mode-switch* #js {:className "chat"}))))

(t/deftest the-switch-shows-the-mode
  (t/is (= "" (render-switch {})) "hidden until the daemon said which mode holds")
  (let [markup (render-switch (assoc-in loaded [:penforge :connection :status] :connected))]
    (t/is (str/includes? markup "class=\"chat\""))
    (t/is (re-find #"checked=\"\"[^>]*value=\"manual\"|value=\"manual\"[^>]*checked=\"\"" markup))
    (t/is (not (str/includes? markup "disabled"))))
  (t/is (str/includes? (render-switch loaded) "disabled") "nothing to switch without the daemon"))

(t/deftest only-known-modes-are-sent
  (t/is (= :auto (mode/parse-mode "auto")))
  (t/is (= :manual (mode/parse-mode "manual")))
  (t/is (nil? (mode/parse-mode "bypass")))
  (let [sent (atom nil)]
    (with-redefs [client/send! (fn [message] (reset! sent message) true)]
      (ptk/effect (settings/set-permission-mode :auto) {} nil))
    (t/is (= "auto" (:permission-mode @sent)))))
