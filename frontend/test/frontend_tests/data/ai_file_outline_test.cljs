;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.data.ai-file-outline-test
  "Read-only outline of another file of the project for the AI chat:
  overview, layer trees, the chat's project file attachment and the
  management call only the bundled MCP plugin may make."
  (:require
   [app.common.test-helpers.components :as cthc]
   [app.common.test-helpers.compositions :as ctho]
   [app.common.test-helpers.ids-map :as cthi]
   [app.common.test-helpers.shapes :as cths]
   [app.common.test-helpers.tokens :as ctht]
   [app.common.types.tokens-lib :as ctob]
   [app.common.uuid :as uuid]
   [app.main.data.ai.chat :as chat]
   [app.main.data.ai.file-outline :as outline]
   [app.main.data.ai.protocol :as proto]
   [app.main.repo :as rp]
   [app.main.store :as st]
   [app.plugins.management :as management]
   [app.plugins.register :as r]
   [app.util.object :as obj]
   [beicon.v2.core :as rx]
   [cljs.test :as t :include-macros true]
   [frontend-tests.helpers.mock :as mock]))

(def ^:private text-content
  {:type "root"
   :children [{:type "paragraph-set"
               :children [{:type "paragraph"
                           :children [{:text "Users"
                                       :font-family "Inter"
                                       :font-size "24"
                                       :font-weight "700"
                                       :fill-color "#111111"}]}]}]})

(defn- sample-admin-file
  "An admin file: one board with a title and a card, a component, a
  color, a typography and tokens."
  []
  (-> (ctht/sample-file-with-tokens
       :file-id :admin
       :name "Admin dashboard"
       :page-label :users-page
       :lib-fn #(-> %
                    (ctob/add-set (ctob/make-token-set :id (cthi/new-id! :core) :name "core"))
                    (ctob/add-theme (ctob/make-token-theme :id (cthi/new-id! :light)
                                                           :name "light"
                                                           :group "mode"
                                                           :sets #{"core"}))
                    (ctob/add-token (cthi/id :core)
                                    (ctob/make-token :id (cthi/new-id! :primary)
                                                     :name "color.primary"
                                                     :type :color
                                                     :value "#3366ff"))))
      (ctho/add-frame :users-board :name "Users")
      (cths/add-sample-shape :title :type :text :name "Title" :parent-label :users-board
                             :content text-content)
      (cths/add-sample-shape :card :type :rect :name "Card" :parent-label :users-board
                             :fills (cths/sample-fills-color :fill-color "#ffffff"))
      (ctho/add-frame :button-main :name "Button")
      (cthc/make-component :button :button-main)
      (cths/add-sample-library-color :brand :name "Brand" :color "#3366ff")
      (cths/add-sample-typography :heading :name "Heading" :font-family "Inter" :font-size "24")))

(t/deftest overview-lists-pages-boards-and-shared-styles
  (let [file     (sample-admin-file)
        overview (outline/get-overview file)
        page     (first (:pages overview))]
    (t/is (= "Admin dashboard" (:name overview)))
    (t/is (= (cthi/id :users-page) (:id page)))
    (t/is (= #{"Users" "Button"} (set (map :name (:boards page)))))
    (t/is (= 2 (:child-count (some #(when (= "Users" (:name %)) %) (:boards page)))))
    (t/is (= ["Button"] (map :name (:components overview))))
    (t/is (= [{:id (cthi/id :brand) :name "Brand" :color "#3366ff"}] (:colors overview)))
    (t/is (= "Inter" (:font-family (first (:typographies overview)))))
    (t/is (= ["core"] (get-in overview [:tokens :sets])))
    (t/is (= [{:set "core" :name "color.primary" :type :color :value "#3366ff"}]
             (get-in overview [:tokens :tokens])))
    (t/is (= [{:name "light" :group "mode" :sets ["core"]}]
             (get-in overview [:tokens :themes])))
    (t/is (nil? (:truncated overview)))))

(t/deftest overview-says-how-many-items-it-left-out
  (let [file     (reduce (fn [file n]
                           (cths/add-sample-library-color file (keyword (str "c" n))
                                                          :name (str "C" n) :color "#000000"))
                         (sample-admin-file)
                         (range outline/max-items))
        overview (outline/get-overview file)]
    (t/is (= outline/max-items (count (:colors overview))))
    (t/is (= {:colors (inc outline/max-items)} (:truncated overview)))))

(t/deftest layers-read-a-page-or-a-board-to-a-depth
  (let [file    (sample-admin-file)
        page-id (cthi/id :users-page)
        board   (outline/get-layers file page-id (cthi/id :users-board) 2)
        layer   (first (:layers board))
        title   (some #(when (= "Title" (:name %)) %) (:children layer))
        card    (some #(when (= "Card" (:name %)) %) (:children layer))
        shallow (outline/get-layers file page-id nil 1)]
    (t/is (= "Users" (:name layer)))
    (t/is (= "Users" (:text title)))
    (t/is (= {:font-family "Inter" :font-size "24" :font-weight "700" :fill-color "#111111"}
             (:font title)))
    (t/is (= [{:color "#ffffff"}] (:fills card)))
    (t/is (= #{"Users" "Button"} (set (map :name (:layers shallow)))))
    (t/is (every? #(nil? (:children %)) (:layers shallow)))
    (t/is (= outline/default-depth (:depth (outline/get-layers file page-id nil nil))))
    (t/is (= outline/max-depth (:depth (outline/get-layers file page-id nil 99))))
    (t/is (nil? (outline/get-layers file (uuid/next) nil 2)))
    (t/is (nil? (outline/get-layers file page-id (uuid/next) 2)))))

;; --- Chat attachment

(t/deftest chat-attaches-other-project-files-once
  (let [open-id  (uuid/next)
        admin-id (uuid/next)
        files    [{:id open-id :name "App"}
                  {:id admin-id :name "admin" :project-id (uuid/next)}
                  {:id (uuid/next) :name "Old" :deleted-at "2026-01-01"}
                  {:id (uuid/next) :name "Brand"}]
        chat     (-> {:attachments []}
                     (chat/add-project-file-attachment admin-id "admin")
                     (chat/add-project-file-attachment admin-id "admin"))]
    (t/is (= ["admin" "Brand"] (map :name (chat/other-project-files files open-id))))
    (t/is (= [{:kind "penpot-file" :file-id (str admin-id) :name "admin"}] (:attachments chat)))
    (t/is (= (str admin-id) (chat/attachment-key (first (:attachments chat)))))
    (t/is (proto/valid-client-message?
           (proto/chat-send {:rid "r1" :conversation-id "c1" :text "bak"
                             :attachments (:attachments chat)})))))

;; --- Management call

(defn- message
  [promise]
  (.then promise (fn [] nil) #(.-message %)))

(t/deftest ^:async only-the-mcp-plugin-reads-files
  (let [file-id (str (uuid/next))]
    (t/is (= "Only the Penforge AI may read file contents"
             (await (message (.penforgeReadFile (management/create-context (str uuid/zero)) file-id)))))
    (t/is (= "Expected a file UUID"
             (await (message (.penforgeReadFile (management/create-context r/mcp-plugin-id) "admin")))))))

(t/deftest ^:async mcp-plugin-reads-a-file-it-has-not-opened
  (let [file     (sample-admin-file)
        requests (atom [])]
    (await
     (mock/with-mocks*
       {st/state (atom {:features #{}})
        rp/cmd!  (mock/stub (fn [command params]
                              (swap! requests conj [command params])
                              (rx/of file)))}
       (let [context  (management/create-context r/mcp-plugin-id)
             overview (await (.penforgeReadFile context (str (:id file))))
             layers   (await (.penforgeReadFile context (str (:id file))
                                                #js {:pageId (str (cthi/id :users-page))
                                                     :nodeId (str (cthi/id :users-board))
                                                     :depth 1}))
             missing  (await (message (.penforgeReadFile context (str (:id file))
                                                         #js {:pageId (str (uuid/next))})))]
         (t/is (= "Admin dashboard" (obj/get overview "name")))
         (t/is (= "Users" (-> (obj/get overview "pages") (aget 0) (obj/get "boards")
                              (.find #(= "Users" (obj/get % "name")))
                              (obj/get "name"))))
         (t/is (= "Users" (-> (obj/get layers "layers") (aget 0) (obj/get "name"))))
         (t/is (= 2 (-> (obj/get layers "layers") (aget 0) (obj/get "childCount"))))
         (t/is (= "Page not found in the file" missing))
         (t/is (every? #(= :get-file (first %)) @requests))
         (t/is (= {:id (:id file) :features #{}} (second (first @requests)))))))))

(t/deftest ^:async mcp-plugin-reads-a-loaded-file-from-the-state
  (let [file     (sample-admin-file)
        requests (atom [])]
    (await
     (mock/with-mocks*
       {st/state (atom {:files {(:id file) file}})
        rp/cmd!  (mock/stub (fn [& args] (swap! requests conj args) (rx/empty)))}
       (let [overview (await (.penforgeReadFile (management/create-context r/mcp-plugin-id)
                                                (str (:id file))))]
         (t/is (= "Admin dashboard" (obj/get overview "name")))
         (t/is (= [] @requests)))))))
