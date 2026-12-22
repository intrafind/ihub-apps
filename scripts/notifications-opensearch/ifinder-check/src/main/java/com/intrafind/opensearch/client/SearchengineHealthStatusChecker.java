// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
package com.intrafind.opensearch.client;

/**
 * Stands in for iFinder's checker (searchengine-client-spring-boot-starter), which needs the
 * high-level REST client. The check script waits for OpenSearch itself before it starts.
 */
public class SearchengineHealthStatusChecker {

  public void waitForSearchengine() {}
}
