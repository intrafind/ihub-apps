// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
package com.intrafind.notifications;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.intrafind.opensearch.client.SearchengineHealthStatusChecker;
import com.intrafind.opensearch.repository.OpenSearchRepositoryIndexManagerFactory;
import com.intrafind.opensearch.repository.migration.OpenSearchRepositoryMigrationHistoryRecorder;
import com.intrafind.opensearch.repository.migration.OpenSearchRepositoryMigrationLockManager;
import com.intrafind.opensearch.repository.migration.OpenSearchRepositoryMigrationProperties;
import io.micrometer.observation.ObservationRegistry;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.apache.hc.core5.http.Header;
import org.apache.hc.core5.http.HttpHost;
import org.apache.hc.core5.http.message.BasicHeader;
import org.opensearch.client.RestClient;
import org.opensearch.client.json.jackson.JacksonJsonpMapper;
import org.opensearch.client.opensearch.OpenSearchClient;
import org.opensearch.client.transport.rest_client.RestClientTransport;

/**
 * iFinder's notification library on the command line, one operation per call, the answer as JSON
 * on stdout. It sits in the library's package to build {@link NotificationService} as {@link
 * NotificationsConfiguration} does, without Spring.
 *
 * <pre>
 * ensure                          create or migrate both indexes, as every iFinder service does
 * list-mine USER [LANG]           what the searchbar's bell shows USER (read ones included)
 * mark-read USER ID [LANG]        mark read, as the user does in iFinder
 * dismiss USER ID [LANG]          dismiss, as the user does in iFinder
 * get ID                          the stored notification, or {"found":false}
 * publish USER TITLE              a TARGETED notification published in-process (like ragtime's)
 * delete-expired DAYS             the cleanup job: expired, or older than DAYS (0 = expiry only)
 * </pre>
 *
 * The OpenSearch URL comes from {@code OPENSEARCH_URL} (default http://localhost:9200), basic auth
 * from {@code OPENSEARCH_USERNAME} and {@code OPENSEARCH_PASSWORD}.
 */
public final class IFinderNotificationsCli {

  private static final ObjectMapper JSON = new ObjectMapper();

  private IFinderNotificationsCli() {}

  public static void main(String[] args) throws Exception {
    String url = System.getenv().getOrDefault("OPENSEARCH_URL", "http://localhost:9200");
    String user = System.getenv("OPENSEARCH_USERNAME");
    Header[] headers =
        user == null || user.isEmpty()
            ? new Header[0]
            : new Header[] {
              new BasicHeader(
                  "Authorization",
                  "Basic "
                      + Base64.getEncoder()
                          .encodeToString(
                              (user + ":" + System.getenv().getOrDefault("OPENSEARCH_PASSWORD", ""))
                                  .getBytes(StandardCharsets.UTF_8)))
            };
    try (RestClient restClient =
            RestClient.builder(HttpHost.create(url)).setDefaultHeaders(headers).build();
        RestClientTransport transport =
            new RestClientTransport(restClient, new JacksonJsonpMapper())) {
      OpenSearchClient client = new OpenSearchClient(transport);
      Object answer = run(client, args);
      System.out.println(JSON.writeValueAsString(answer));
    } catch (NotificationNotFoundException e) {
      System.out.println(JSON.writeValueAsString(Map.of("error", "not_found")));
    } catch (IllegalArgumentException e) {
      System.out.println(
          JSON.writeValueAsString(Map.of("error", "invalid", "message", e.getMessage())));
    }
  }

  private static Object run(OpenSearchClient client, String[] args) {
    String command = args.length > 0 ? args[0] : "";
    NotificationService service = service(client);
    switch (command) {
      case "ensure":
        return Map.of("ok", true);
      case "list-mine":
        {
          UserNotificationPage page =
              service.listMine(args[1], languages(args, 2), null, true, false, 1000, null);
          Map<String, Object> answer = new LinkedHashMap<>();
          answer.put("unreadCount", page.unreadCount());
          answer.put(
              "items",
              page.page().items().stream().map(IFinderNotificationsCli::userNotification).toList());
          return answer;
        }
      case "mark-read":
        return userNotification(service.markRead(args[1], args[2], languages(args, 3)));
      case "dismiss":
        return userNotification(service.markDismissed(args[1], args[2], languages(args, 3)));
      case "get":
        return service.list(null, null, null, null, null, 1000, null).items().stream()
            .filter(n -> n.id().equals(args[1]))
            .findFirst()
            .<Object>map(IFinderNotificationsCli::notification)
            .orElse(Map.of("found", false));
      case "publish":
        {
          NotificationDraft draft =
              new NotificationDraft(
                  "IFINDER_CHECK",
                  NotificationScope.TARGETED,
                  "ifinder-check",
                  Map.of("en", args[2]),
                  Map.of(),
                  null,
                  Set.of(args[1]),
                  null,
                  null);
          return notification(service.create(draft));
        }
      case "delete-expired":
        return Map.of("deleted", service.deleteExpired(Duration.ofDays(Long.parseLong(args[1]))));
      default:
        throw new IllegalArgumentException("Unknown command: " + command);
    }
  }

  /** The service as {@link NotificationsConfiguration} builds it; creates or migrates the indexes. */
  private static NotificationService service(OpenSearchClient client) {
    SearchengineHealthStatusChecker health = new SearchengineHealthStatusChecker();
    OpenSearchRepositoryMigrationProperties migration = new OpenSearchRepositoryMigrationProperties();
    OpenSearchRepositoryIndexManagerFactory factory =
        new OpenSearchRepositoryIndexManagerFactory(
            client,
            health,
            new OpenSearchRepositoryMigrationLockManager(client, migration, health),
            new OpenSearchRepositoryMigrationHistoryRecorder(client, migration, health));
    NotificationStore store =
        new NotificationStore(client, factory, new NotificationIndexProperties());
    NotificationStateStore stateStore =
        new NotificationStateStore(client, factory, new NotificationStateIndexProperties());
    return new NotificationService(store, stateStore, Clock.systemUTC(), ObservationRegistry.NOOP);
  }

  private static List<Locale.LanguageRange> languages(String[] args, int index) {
    return NotificationLanguages.parse(args.length > index ? args[index] : "en");
  }

  private static Map<String, Object> userNotification(UserNotification n) {
    Map<String, Object> map = new LinkedHashMap<>();
    map.put("id", n.id());
    map.put("type", n.type());
    map.put("scope", n.scope().name());
    map.put("context", n.context());
    map.put("title", n.title());
    map.put("body", n.body());
    map.put("data", n.data());
    map.put("createdAt", text(n.createdAt()));
    map.put("activeFrom", text(n.activeFrom()));
    map.put("expiresAt", text(n.expiresAt()));
    map.put("readAt", text(n.readAt()));
    map.put("dismissedAt", text(n.dismissedAt()));
    return map;
  }

  private static Map<String, Object> notification(Notification n) {
    Map<String, Object> map = new LinkedHashMap<>();
    map.put("found", true);
    map.put("id", n.id());
    map.put("type", n.type());
    map.put("scope", n.scope().name());
    map.put("context", n.context());
    map.put("title", n.title());
    map.put("recipientUserIds", n.recipientUserIds());
    map.put("createdAt", text(n.createdAt()));
    map.put("activeFrom", text(n.activeFrom()));
    map.put("expiresAt", text(n.expiresAt()));
    return map;
  }

  private static String text(Instant instant) {
    return instant == null ? null : instant.toString();
  }
}
