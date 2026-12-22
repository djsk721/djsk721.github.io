---
layout: default
permalink: /
---

<div class="list-toolbar">
  <div class="list-title-group">
    <h2 aria-live="polite" aria-atomic="true"><span id="listTitle">전체 글</span> <span class="list-count" id="listCount">{{ site.posts | size }}</span></h2>
    <label class="list-select category-select" hidden>
      <select id="postCategory" aria-label="카테고리 선택">
        <option value="">전체 글</option>
        {% assign categories = site.categories | sort %}
        {% for category in categories %}
          {% assign id = category[0] | slugify %}
          <option value="{{ id }}">{% include category-name.html name=id %}</option>
        {% endfor %}
      </select>
    </label>
  </div>
  <div class="list-controls" hidden>
    <label class="list-select">
      <select id="postOrder" aria-label="글 정렬">
        <option value="new">최신순</option>
        <option value="old">오래된순</option>
      </select>
    </label>
    <button id="compactMode" type="button">간단히 보기</button>
  </div>
</div>

<ul class="post-list">
  {% for post in site.posts %}
  <li class="post-row" data-categories="{% for cat in post.categories %}{{ cat | slugify }} {% endfor %}">
    <a class="post-row-link" href="{{ post.url | relative_url }}">
      <div class="post-row-header">
        {% if post.categories.size > 0 %}
          {% assign category_id = post.categories.first | slugify %}
          <span class="chip chip--category">{% include category-name.html name=category_id %}</span>
        {% endif %}
        <time class="post-row-date" datetime="{{ post.date | date_to_xmlschema }}">{{ post.date | date: "%Y. %m. %d" }}</time>
        <span class="reading-time">{% include reading-time.html content=post.content %}</span>
      </div>
      <h3 class="post-row-title">{{ post.title | escape }}</h3>
      <p class="post-row-excerpt">{{ post.description | default: post.excerpt | strip_html | strip | escape }}</p>
      {% if post.tags.size > 0 %}
        <div class="post-row-tags">
          {% for tag in post.tags limit: 2 %}<span>#{{ tag | escape }}</span>{% endfor %}
          {% if post.tags.size > 2 %}<span>+{{ post.tags.size | minus: 2 }}</span>{% endif %}
        </div>
      {% endif %}
    </a>
  </li>
  {% endfor %}
</ul>

<script src="{{ '/assets/js/posts.js' | relative_url }}?v={{ site.time | date: '%s' }}" defer></script>
