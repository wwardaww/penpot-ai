;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.data.ai.file-outline
  "Read-only outline of a Penpot file for the Penforge AI, so the chat
  can read another file of the project (pages, boards, layers, texts,
  colors, typographies, components and tokens) without opening it.

  `get-file` loads a file the way the workspace loads its libraries and
  never sends a change; `get-overview` and `get-layers` turn the loaded
  data into small maps whose lists stop at fixed limits and say so under
  `:truncated`."
  (:require
   [app.common.types.components-list :as ctkl]
   [app.common.types.text :as txt]
   [app.common.types.tokens-lib :as ctob]
   [app.common.uuid :as uuid]
   [app.main.data.helpers :as dsh]
   [app.main.features.pointer-map :as fpmap]
   [app.main.repo :as rp]
   [beicon.v2.core :as rx]))

(def max-pages 50)
(def max-boards 100)
(def max-items 300)
(def max-tokens 500)
(def max-themes 100)
(def max-nodes 400)
(def default-depth 3)
(def max-depth 8)
(def max-text-chars 400)

(defn- add-capped
  "Puts at most `limit` of `items` under `k` of `result`; the total goes
  under `[:truncated k]` when some are left out."
  [result k items limit]
  (let [items (vec items)
        total (count items)]
    (cond-> (assoc result k (into [] (take limit) items))
      (> total limit)
      (assoc-in [:truncated k] total))))

(defn- get-fill-summary
  [fill]
  (cond
    (some? (:fill-color fill))
    (cond-> {:color (:fill-color fill)}
      (some-> (:fill-opacity fill) (not= 1))
      (assoc :opacity (:fill-opacity fill)))

    (some? (:fill-color-gradient fill))
    {:gradient (some-> fill :fill-color-gradient :type name)}

    (some? (:fill-image fill))
    {:image true}))

(defn- get-text
  "Plain text of a text layer, cut at `max-text-chars`."
  [shape]
  (when-let [content (:content shape)]
    (let [text (txt/content->text content)]
      (if (> (count text) max-text-chars)
        (str (subs text 0 max-text-chars) "…")
        text))))

(defn- get-font
  "Font of the first text run of a text layer."
  [shape]
  (when-let [node (some->> (:content shape) (txt/node-seq txt/is-text-node?) first)]
    (not-empty
     (into {}
           (filter (comp some? val))
           (select-keys node [:font-family :font-size :font-weight :font-style
                              :line-height :letter-spacing :fill-color])))))

(defn- get-layer-summary
  "What one layer says about itself, without its children."
  [shape]
  (let [fills (into [] (keep get-fill-summary) (:fills shape))
        text? (= :text (:type shape))]
    (cond-> {:id          (:id shape)
             :name        (:name shape)
             :type        (:type shape)
             :x           (:x shape)
             :y           (:y shape)
             :width       (:width shape)
             :height      (:height shape)
             :child-count (count (:shapes shape))}
      (seq fills)           (assoc :fills fills)
      (:hidden shape)       (assoc :hidden true)
      (:layout shape)       (assoc :layout (:layout shape))
      (:component-id shape) (assoc :component-id (:component-id shape))
      (:main-instance shape) (assoc :main-component true)
      text?                 (assoc :text (get-text shape))
      text?                 (assoc :font (get-font shape)))))

(defn- get-page-summary
  "A page with its top-level layers (boards, mostly), without their
  fills and texts."
  [page]
  (let [objects (:objects page)
        top     (keep #(get objects %) (:shapes (get objects uuid/zero)))]
    (-> {:id (:id page) :name (:name page)}
        (add-capped :boards
                    (map #(dissoc (get-layer-summary %) :fills :font :text) top)
                    max-boards))))

(defn- get-component-summary
  [component]
  (cond-> {:id   (:id component)
           :name (:name component)}
    (seq (:path component))        (assoc :path (:path component))
    (:main-instance-id component)  (assoc :main-instance-id (:main-instance-id component))
    (:main-instance-page component) (assoc :page-id (:main-instance-page component))
    (:variant-id component)        (assoc :variant-id (:variant-id component))))

(defn- get-color-summary
  [color]
  (cond-> {:id (:id color) :name (:name color)}
    (seq (:path color))     (assoc :path (:path color))
    (:color color)          (assoc :color (:color color))
    (some-> (:opacity color) (not= 1)) (assoc :opacity (:opacity color))
    (:gradient color)       (assoc :gradient (some-> color :gradient :type name))
    (:image color)          (assoc :image true)))

(defn- get-typography-summary
  [typography]
  (cond-> (select-keys typography [:id :name :font-family :font-size :font-weight
                                   :font-style :line-height :letter-spacing :text-transform])
    (seq (:path typography)) (assoc :path (:path typography))))

(defn- get-tokens-summary
  "Sets with their tokens and the themes of a tokens library."
  [tokens-lib]
  (let [sets   (ctob/get-sets tokens-lib)
        tokens (for [token-set sets
                     token     (vals (ctob/get-tokens tokens-lib (ctob/get-id token-set)))]
                 {:set   (ctob/get-name token-set)
                  :name  (:name token)
                  :type  (:type token)
                  :value (:value token)})
        themes (map (fn [theme]
                      (cond-> {:name (:name theme)
                               :sets (vec (:sets theme))}
                        (seq (:group theme)) (assoc :group (:group theme))))
                    (ctob/get-themes-no-hidden tokens-lib))]
    (-> {:sets (mapv ctob/get-name sets)}
        (add-capped :tokens tokens max-tokens)
        (add-capped :themes themes max-themes))))

(defn get-overview
  "Outline of a loaded file: its pages with their top-level boards, and
  its components, colors, typographies and tokens."
  [file]
  (let [data       (:data file)
        pages      (keep #(get-in data [:pages-index %]) (:pages data))
        tokens-lib (:tokens-lib data)]
    (-> {:id         (:id file)
         :name       (:name file)
         :project-id (:project-id file)
         :revn       (:revn file)}
        (add-capped :pages (map get-page-summary pages) max-pages)
        (add-capped :components (map get-component-summary (ctkl/components-seq data)) max-items)
        (add-capped :colors (map get-color-summary (vals (:colors data))) max-items)
        (add-capped :typographies (map get-typography-summary (vals (:typographies data))) max-items)
        (cond-> (ctob/tokens-lib? tokens-lib)
          (assoc :tokens (get-tokens-summary tokens-lib)))
        (cond-> (:tokens-source data)
          (assoc :tokens-source (:tokens-source data))))))

(defn- clamp-depth
  [depth]
  (if (number? depth)
    (-> depth (max 1) (min max-depth))
    default-depth))

(defn get-layers
  "Layer tree of one page of a loaded file, from `node-id` or from the
  page's top-level layers, `depth` levels deep and at most `max-nodes`
  layers. Nil when the page or the node is not in the file."
  [file page-id node-id depth]
  (when-let [page (get-in file [:data :pages-index page-id])]
    (let [objects (:objects page)
          depth   (clamp-depth depth)
          start   (if node-id [node-id] (:shapes (get objects uuid/zero)))
          budget  (volatile! max-nodes)
          walk    (fn walk [id level]
                    (when-let [shape (get objects id)]
                      (when (pos? @budget)
                        (vswap! budget dec)
                        (let [summary  (get-layer-summary shape)
                              children (:shapes shape)]
                          (if (and (< level depth) (seq children))
                            (assoc summary :children (into [] (keep #(walk % (inc level))) children))
                            summary)))))]
      (when (or (nil? node-id) (contains? objects node-id))
        (let [layers (into [] (keep #(walk % 1)) start)]
          (cond-> {:file-id   (:id file)
                   :page-id   page-id
                   :page-name (:name page)
                   :depth     depth
                   :layers    layers}
            (not (pos? @budget))
            (assoc :truncated {:layers max-nodes})))))))

(defn get-file
  "Loads a file with its data resolved. A file the workspace already
  holds (the open one or one of its libraries) comes from the state, so
  it carries the edits not yet saved; any other is read from the backend
  without opening it."
  [state file-id]
  (let [file (dsh/lookup-file state file-id)]
    (if (some? (get-in file [:data :pages-index]))
      (rx/of file)
      (->> (rp/cmd! :get-file {:id file-id :features (:features state)})
           (rx/mapcat fpmap/resolve-file)))))
